use super::*;
use refral_core::{ResourceOperation, UniformInput, UniformSetter, UniformWidth};
use UniformSetter::*;
use UniformWidth::*;

const INPUT_BYTES: usize = 128 * 1024;
const INVALID_BATCH: u32 = u32::MAX;
const VAO: u32 = 19;
const USE_PROGRAM: u32 = 20;
const DRAW_ARRAYS: u32 = 21;
const DRAW_ELEMENTS: u32 = 22;
const FIRST_NUMERIC: u32 = 23;
const UNIFORM_1F: u32 = 29;
const FIRST_STATE: u32 = 30;
const STATE_BINDS: [(&str, ObjectKind); 2] = [
    ("bindTexture", ObjectKind::Texture),
    ("bindFramebuffer", ObjectKind::Framebuffer),
];
// Opcodes 33 onward. 'u' is u32, 'i' is i32, 'b' is a u32 Boolean,
// and 'd' is f64. Keep this table in sync with the TS writer.
const STATE: [(&str, &[u8]); 24] = [
    ("enableVertexAttribArray", b"u"),
    ("disableVertexAttribArray", b"u"),
    ("vertexAttribPointer", b"uiubid"),
    ("activeTexture", b"u"),
    ("colorMask", b"bbbb"),
    ("depthMask", b"b"),
    ("depthFunc", b"u"),
    ("blendFunc", b"uu"),
    ("blendFuncSeparate", b"uuuu"),
    ("blendEquation", b"u"),
    ("blendEquationSeparate", b"uu"),
    ("cullFace", b"u"),
    ("clearColor", b"dddd"),
    ("clearDepth", b"d"),
    ("clearStencil", b"i"),
    ("blendColor", b"dddd"),
    ("polygonOffset", b"dd"),
    ("stencilFunc", b"uiu"),
    ("stencilFuncSeparate", b"uuiu"),
    ("stencilMask", b"u"),
    ("stencilMaskSeparate", b"uu"),
    ("stencilOp", b"uuu"),
    ("stencilOpSeparate", b"uuuu"),
    ("depthRange", b"dd"),
];
const NUMERIC: [&str; 6] = [
    "clear",
    "viewport",
    "scissor",
    "enable",
    "disable",
    "frontFace",
];

// Opcode order is ABI batch v1, including the legacy scalar records.
const SCALARS: [UniformSetter; 8] = [
    Float(One),
    Float(Two),
    Float(Three),
    Float(Four),
    Int(One),
    Int(Two),
    Int(Three),
    Int(Four),
];
const LISTS: [UniformSetter; 11] = [
    FloatList(One),
    FloatList(Two),
    FloatList(Three),
    FloatList(Four),
    IntList(One),
    IntList(Two),
    IntList(Three),
    IntList(Four),
    Matrix2,
    Matrix3,
    Matrix4,
];

#[derive(Default)]
pub(super) struct Storage {
    input: Vec<u8>,
    output: Vec<u8>,
    resource_owners: Vec<ResourceOperation>,
}

struct Input<'a>(&'a [u8]);

impl<'a> Input<'a> {
    fn take(&mut self, size: usize) -> Option<&'a [u8]> {
        let (head, tail) = self.0.split_at_checked(size)?;
        self.0 = tail;
        Some(head)
    }

    fn u32(&mut self) -> Option<u32> {
        Some(u32::from_le_bytes(self.take(4)?.try_into().ok()?))
    }

    fn f64(&mut self) -> Option<f64> {
        Some(f64::from_le_bytes(self.take(8)?.try_into().ok()?))
    }

    fn numbers(&mut self) -> Option<[f64; 4]> {
        let bytes = self.take(32)?;
        Some(std::array::from_fn(|idx| {
            f64::from_le_bytes(bytes[idx * 8..idx * 8 + 8].try_into().unwrap())
        }))
    }

    fn object(&mut self, kind: ObjectKind) -> Option<Option<ObjectHandle>> {
        let (context_id, slot, generation) = (self.u32()?, self.u32()?, self.u32()?);
        Some(
            (context_id != 0 || slot != 0 || generation != 0).then_some(ObjectHandle {
                kind,
                context_id,
                slot,
                generation,
            }),
        )
    }

    fn handle(&mut self, kind: ObjectKind) -> Option<Argument> {
        Some(self.object(kind)?.map_or(Argument::Null, Argument::Handle))
    }
}

#[no_mangle]
pub extern "C" fn rf_batch_protocol_version() -> u32 {
    1
}

#[no_mangle]
pub extern "C" fn rf_batch_numeric_opcode_max() -> u32 {
    FIRST_NUMERIC + NUMERIC.len() as u32 - 1
}

#[no_mangle]
pub extern "C" fn rf_batch_uniform1f_opcode() -> u32 {
    UNIFORM_1F
}

#[no_mangle]
pub extern "C" fn rf_batch_state_opcodes() -> u32 {
    1
}

#[no_mangle]
pub extern "C" fn rf_batch_finish_state_reply() {
    with_state((), |state| state.core.finish_draw_reply());
}

#[no_mangle]
pub extern "C" fn rf_batch_input_pointer() -> usize {
    with_state(0, |state| {
        let input = &mut state.render_transport.batch.input;
        if input.is_empty() && !reserve(input, INPUT_BYTES) {
            state.core.record_error(OUT_OF_MEMORY);
            return 0;
        }
        input.as_mut_ptr() as usize
    })
}

#[no_mangle]
pub extern "C" fn rf_batch_output_pointer() -> usize {
    with_state(0, |state| {
        state.render_transport.batch.output.as_ptr() as usize
    })
}

#[no_mangle]
pub extern "C" fn rf_batch_run(length: u32, width: u32, height: u32) -> u32 {
    rf_batch_run_compact(length, width, height, 0)
}

#[no_mangle]
pub extern "C" fn rf_batch_run_compact(
    length: u32,
    width: u32,
    height: u32,
    supported: u32,
) -> u32 {
    run(length, width, height, supported, false)
}

#[no_mangle]
pub extern "C" fn rf_batch_run_state(length: u32, width: u32, height: u32, supported: u32) -> u32 {
    run(length, width, height, supported, true)
}

fn run(length: u32, width: u32, height: u32, supported: u32, state_opcodes: bool) -> u32 {
    with_state(INVALID_BATCH, |state| {
        let core = &mut state.core;
        if state_opcodes {
            core.begin_draw_reply();
        }
        let storage = &mut state.render_transport.batch;
        storage.output.clear();
        storage.resource_owners.clear();
        let Some(data) = storage.input.get(..length as usize) else {
            return INVALID_BATCH;
        };
        let mut input = Input(data);
        core.render_invoke(
            "setSurfaceSize",
            &[
                Argument::Number(width.into()),
                Argument::Number(height.into()),
            ],
        );
        let mut previous = DrawReferences {
            enabled: supported & (RASTER_REFERENCE | GEOMETRY_REFERENCE | TEXTURE_REFERENCE),
            ..Default::default()
        };
        while !input.0.is_empty() {
            let Some(opcode) = input.u32() else {
                return INVALID_BATCH;
            };
            if matches!(opcode, DRAW_ARRAYS | DRAW_ELEMENTS) {
                let Some(numbers) = input.numbers() else {
                    return INVALID_BATCH;
                };
                if !publish_draw(
                    core,
                    &mut storage.output,
                    &mut storage.resource_owners,
                    opcode == DRAW_ELEMENTS,
                    numbers,
                    &mut previous,
                ) {
                    return INVALID_BATCH;
                }
                continue;
            }
            if opcode <= 18 || opcode == UNIFORM_1F {
                if uniform(core, &mut input, opcode).is_none() {
                    return INVALID_BATCH;
                }
                continue;
            }
            if opcode >= FIRST_STATE {
                if !state_opcodes || dispatch_state(core, &mut input, opcode).is_none() {
                    return INVALID_BATCH;
                }
                continue;
            }
            let Some(reply) = dispatch(core, &mut input, opcode) else {
                return INVALID_BATCH;
            };
            if !publish(
                core,
                &mut storage.output,
                &mut storage.resource_owners,
                reply,
                opcode,
            ) {
                return INVALID_BATCH;
            }
        }
        u32::try_from(storage.output.len()).unwrap_or(INVALID_BATCH)
    })
}

fn uniform(core: &mut BufferCore, input: &mut Input<'_>, opcode: u32) -> Option<()> {
    let location = input.object(ObjectKind::UniformLocation)?;
    match opcode {
        UNIFORM_1F => {
            let value = input.f64()?;
            core.set_uniform_typed(
                location,
                Float(One),
                false,
                UniformInput::Scalar([value, 0.0, 0.0, 0.0]),
            );
            Some(())
        }
        0..=7 => {
            core.set_uniform_typed(
                location,
                SCALARS[opcode as usize],
                false,
                UniformInput::Scalar(input.numbers()?),
            );
            Some(())
        }
        8..=18 => {
            let transpose = input.u32()? != 0;
            let count = input.u32()? as usize;
            let (words, _) = input.take(count.checked_mul(4)?)?.as_chunks::<4>();
            core.set_uniform_typed(
                location,
                LISTS[(opcode - 8) as usize],
                transpose,
                UniformInput::ListWords(words),
            );
            Some(())
        }
        _ => None,
    }
}

fn dispatch_state(core: &mut BufferCore, input: &mut Input<'_>, opcode: u32) -> Option<()> {
    match opcode - FIRST_STATE {
        0 => {
            let target = input.u32()?;
            let handle = crate::handle(input.u32()?, input.u32()?, input.u32()?);
            core.bind_buffer(target, handle);
        }
        index @ 1..=2 => {
            let (operation, kind) = STATE_BINDS[index as usize - 1];
            let target = Argument::Number(input.u32()?.into());
            core.render_invoke(operation, &[target, input.handle(kind)?]);
        }
        index => {
            let (operation, signature) = *STATE.get(index as usize - 3)?;
            let mut args = [const { Argument::Null }; 6];
            for (argument, kind) in args.iter_mut().zip(signature) {
                *argument = match kind {
                    b'u' => Argument::Number(input.u32()?.into()),
                    b'i' => Argument::Number((input.u32()? as i32).into()),
                    b'b' => Argument::Boolean(input.u32()? != 0),
                    b'd' => Argument::Number(input.f64()?),
                    _ => unreachable!("unknown state operand type"),
                };
            }
            // These setters cannot emit draws, resources, or artifact releases.
            core.render_invoke(operation, &args[..signature.len()]);
        }
    }
    Some(())
}

fn dispatch(core: &mut BufferCore, input: &mut Input<'_>, opcode: u32) -> Option<Reply> {
    match opcode {
        VAO => Some(core.render_invoke(
            "bindVertexArrayOES",
            &[input.handle(ObjectKind::VertexArray)?],
        )),
        USE_PROGRAM => {
            Some(core.render_invoke("useProgram", &[input.handle(ObjectKind::Program)?]))
        }
        _ => {
            let index = opcode.checked_sub(FIRST_NUMERIC)? as usize;
            Some(core.render_invoke(NUMERIC.get(index)?, &input.numbers()?.map(Argument::Number)))
        }
    }
}

fn publish_draw(
    core: &mut BufferCore,
    output: &mut Vec<u8>,
    owners: &mut Vec<ResourceOperation>,
    indexed: bool,
    numbers: [f64; 4],
    previous: &mut DrawReferences,
) -> bool {
    let texture_reference = (!previous.textures.is_empty())
        .then_some((&previous.texture_signature, previous.textures.as_slice()));
    let Some((snapshot, texture_hit)) = core.plan_draw(
        indexed,
        numbers,
        texture_reference,
        &mut previous.attributes,
    ) else {
        return true;
    };
    let target = snapshot.target;
    if !core.prepare_color_write(&target) {
        previous.attributes = snapshot.attributes;
        return true;
    }
    let flags = previous.flags(&snapshot, texture_hit);
    let (vertex, fragment) = core.draw_uniforms(&snapshot);
    // A draw emits only the draw record and (for a color texture) a following write
    // record. Every preceding command has already published its operations.
    let color_write = usize::from(target.color.is_some());
    let capacity = draw_capacity(&snapshot, vertex.len(), fragment.len(), flags).and_then(|size| {
        size.checked_add(8 + color_write * (12 + crate::resources::WRITE_TEXTURE_BYTES))
    });
    if capacity.is_none_or(|size| output.try_reserve(size).is_err())
        || owners.try_reserve(color_write).is_err()
    {
        core.record_error(OUT_OF_MEMORY);
        return false;
    }
    if previous.enabled & TEXTURE_REFERENCE != 0 && !snapshot.textures.is_empty() {
        core.capture_texture_signature(&snapshot, &mut previous.texture_signature);
    }
    record(output, 1, |bytes| {
        encode_draw(bytes, &snapshot, vertex, fragment, flags)
    });
    previous.advance(snapshot, flags);
    if color_write != 0 {
        // No fallible publication remains. In particular, a transport allocation
        // failure cannot advance an image version and need a rollback here.
        core.finish_color_write(&target);
        let (before, after) = core.take_resource_operations();
        debug_assert!(before.is_empty() && after.len() == 1);
        record(output, 3, |bytes| crate::resources::encode(bytes, &after));
        owners.extend(after);
    }
    true
}

// Reply records are ordered around the GL command. Resource payload pointers
// stay valid until the next batch drain, even if a later command retires storage.
fn publish(
    core: &mut BufferCore,
    output: &mut Vec<u8>,
    owners: &mut Vec<ResourceOperation>,
    reply: Reply,
    opcode: u32,
) -> bool {
    let (before, after) = core.take_resource_operations();
    let releases = core.take_artifact_releases();
    if matches!(reply, Reply::Null)
        && opcode != VAO
        && before.is_empty()
        && after.is_empty()
        && releases.is_empty()
    {
        return true;
    }
    let capacity = reply_capacity(&reply)
        .and_then(|size| size.checked_add(crate::resources::capacity(&before)?))
        .and_then(|size| size.checked_add(crate::resources::capacity(&after)?))
        .and_then(|size| size.checked_add(releases.len().checked_mul(4)?))
        .and_then(|size| size.checked_add(40));
    if capacity.is_none_or(|size| output.try_reserve(size).is_err())
        || owners.try_reserve(before.len() + after.len()).is_err()
    {
        core.rollback_resource_writes(&after);
        core.record_error(OUT_OF_MEMORY);
        return false;
    }

    if !before.is_empty() {
        record(output, 3, |bytes| crate::resources::encode(bytes, &before));
    }
    match reply {
        Reply::Clear(snapshot) => record(output, 2, |bytes| encode_clear(bytes, snapshot)),
        Reply::Boolean(accepted) if opcode == VAO => {
            record(output, 5, |bytes| u32_value(bytes, u32::from(accepted)));
        }
        Reply::Null if opcode == VAO => record(output, 5, |bytes| u32_value(bytes, 0)),
        Reply::Null => {}
        _ => return false,
    }
    if !after.is_empty() {
        record(output, 3, |bytes| crate::resources::encode(bytes, &after));
    }
    if !releases.is_empty() {
        record(output, 4, |bytes| {
            for id in releases {
                u32_value(bytes, id);
            }
        });
    }
    owners.extend(before);
    owners.extend(after);
    true
}

fn record(output: &mut Vec<u8>, kind: u32, encode: impl FnOnce(&mut Vec<u8>)) {
    u32_value(output, kind);
    let length = output.len();
    u32_value(output, 0);
    let payload = output.len();
    encode(output);
    let size = (output.len() - payload) as u32;
    output[length..payload].copy_from_slice(&size.to_le_bytes());
}
