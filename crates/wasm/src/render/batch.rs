use super::*;
use refral_core::{PlannedDraw, ResourceOperation, UniformInput, UniformSetter, UniformWidth};
use UniformSetter::*;
use UniformWidth::*;

const INPUT_BYTES: usize = 512 * 1024;
const INVALID_BATCH: u32 = u32::MAX;
const DRAW_RUN: u32 = 6;
const VALIDATED_DRAW_RUNS: u32 = 1 << 4;
const RANGE_REPEAT: u32 = 7;
const VALIDATED_RANGE_REPEATS: u32 = 1 << 5;
const LOCAL_FIXED_FLOAT_LISTS: u32 = 1 << 6;
const REFERENCE_MASK: u32 =
    RASTER_REFERENCE | GEOMETRY_REFERENCE | TEXTURE_REFERENCE | COMPACT_FRAGMENT_UNIFORMS;
const MAX_RUN_ROWS: u32 = 4096;
const MAX_RUN_PAYLOAD: usize = 8 * 1024 * 1024;
const VAO: u32 = 19;
const USE_PROGRAM: u32 = 20;
const DRAW_ARRAYS: u32 = 21;
const DRAW_ELEMENTS: u32 = 22;
const FIRST_NUMERIC: u32 = 23;
const UNIFORM_1F: u32 = 29;
const UNIFORM_1F_LOCAL: u32 = 64;
const UNIFORM_3FV_LOCAL: u32 = 65;
const UNIFORM_4FV_LOCAL: u32 = 66;
const UNIFORM_MATRIX_3FV_LOCAL: u32 = 67;
const UNIFORM_MATRIX_4FV_LOCAL: u32 = 68;
const UNIFORM_3FV: u32 = 10;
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
        let (payload, tail) = self.0.split_first_chunk::<32>()?;
        self.0 = tail;
        Some([
            f64::from_le_bytes(payload[0..8].try_into().unwrap()),
            f64::from_le_bytes(payload[8..16].try_into().unwrap()),
            f64::from_le_bytes(payload[16..24].try_into().unwrap()),
            f64::from_le_bytes(payload[24..32].try_into().unwrap()),
        ])
    }

    fn object(&mut self, kind: ObjectKind) -> Option<Option<ObjectHandle>> {
        let (payload, tail) = self.0.split_first_chunk::<12>()?;
        self.0 = tail;
        Some(object(payload, kind))
    }

    fn local_uniform(&mut self, core: &BufferCore) -> Option<Option<ObjectHandle>> {
        let slot = self.u32()?;
        let generation = self.u32()?;
        Some((slot != 0 || generation != 0).then(|| ObjectHandle {
            kind: ObjectKind::UniformLocation,
            context_id: core.context_id(),
            slot,
            generation,
        }))
    }

    fn handle(&mut self, kind: ObjectKind) -> Option<Argument> {
        Some(self.object(kind)?.map_or(Argument::Null, Argument::Handle))
    }
}

fn object(payload: &[u8; 12], kind: ObjectKind) -> Option<ObjectHandle> {
    let context_id = u32::from_le_bytes(payload[0..4].try_into().unwrap());
    let slot = u32::from_le_bytes(payload[4..8].try_into().unwrap());
    let generation = u32::from_le_bytes(payload[8..12].try_into().unwrap());
    (context_id != 0 || slot != 0 || generation != 0).then_some(ObjectHandle {
        kind,
        context_id,
        slot,
        generation,
    })
}

#[no_mangle]
pub extern "C" fn rf_batch_protocol_version() -> u32 {
    1
}

#[no_mangle]
pub extern "C" fn rf_batch_optional_capabilities() -> u32 {
    VALIDATED_DRAW_RUNS | VALIDATED_RANGE_REPEATS | LOCAL_FIXED_FLOAT_LISTS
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
pub extern "C" fn rf_batch_uniform1f_local_opcode() -> u32 {
    UNIFORM_1F_LOCAL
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
        if input.is_empty() && !reserve(input, INPUT_BYTES + 7) {
            state.core.record_error(OUT_OF_MEMORY);
            return 0;
        }
        input.as_mut_ptr() as usize + input.as_ptr().align_offset(8)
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
        if length as usize > INPUT_BYTES {
            return INVALID_BATCH;
        }
        let start = storage.input.as_ptr().align_offset(8);
        let Some(data) = storage.input.get(start..start + length as usize) else {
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
            enabled: supported & REFERENCE_MASK,
            ..Default::default()
        };
        let mut run = RunReply {
            enabled: state_opcodes
                && supported & (VALIDATED_DRAW_RUNS | REFERENCE_MASK)
                    == VALIDATED_DRAW_RUNS | REFERENCE_MASK,
            range_enabled: state_opcodes
                && supported & (VALIDATED_RANGE_REPEATS | REFERENCE_MASK)
                    == VALIDATED_RANGE_REPEATS | REFERENCE_MASK,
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
                    &mut run,
                ) {
                    return INVALID_BATCH;
                }
                continue;
            }
            if opcode <= 18
                || matches!(opcode, UNIFORM_1F | UNIFORM_1F_LOCAL)
                || state_opcodes && (UNIFORM_3FV_LOCAL..=UNIFORM_MATRIX_4FV_LOCAL).contains(&opcode)
            {
                let errors = core.error_revision();
                if uniform(core, &mut input, opcode).is_none() {
                    return INVALID_BATCH;
                }
                if run.enabled && (errors == u64::MAX || errors != core.error_revision()) {
                    run.finish(&mut storage.output);
                }
                if errors == u64::MAX || errors != core.error_revision() {
                    run.range = None;
                }
                continue;
            }
            run.finish(&mut storage.output);
            run.range = None;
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
        run.finish(&mut storage.output);
        u32::try_from(storage.output.len()).unwrap_or(INVALID_BATCH)
    })
}

fn uniform(core: &mut BufferCore, input: &mut Input<'_>, opcode: u32) -> Option<()> {
    if opcode == UNIFORM_1F_LOCAL {
        let location = input.local_uniform(core)?;
        let value = f32::from_bits(input.u32()?);
        core.set_uniform_typed(
            location,
            Float(One),
            false,
            UniformInput::Scalar([value.into(), 0.0, 0.0, 0.0]),
        );
        return Some(());
    }
    let fixed_list = match opcode {
        UNIFORM_3FV_LOCAL => Some((FloatList(Three), 3)),
        UNIFORM_4FV_LOCAL => Some((FloatList(Four), 4)),
        UNIFORM_MATRIX_3FV_LOCAL => Some((Matrix3, 9)),
        UNIFORM_MATRIX_4FV_LOCAL => Some((Matrix4, 16)),
        _ => None,
    };
    if let Some((setter, count)) = fixed_list {
        let location = input.local_uniform(core)?;
        let (words, _) = input.take(count * 4)?.as_chunks::<4>();
        core.set_uniform_typed(location, setter, false, UniformInput::ListWords(words));
        return Some(());
    }
    if opcode == UNIFORM_1F {
        let (payload, tail) = input.0.split_first_chunk::<20>()?;
        input.0 = tail;
        let location = object(payload.first_chunk().unwrap(), ObjectKind::UniformLocation);
        let value = f64::from_le_bytes(payload[12..20].try_into().unwrap());
        core.set_uniform_typed(
            location,
            Float(One),
            false,
            UniformInput::Scalar([value, 0.0, 0.0, 0.0]),
        );
        return Some(());
    }
    if opcode == UNIFORM_3FV {
        // The generic path also accepts other lengths, including zero. Do not
        // advance unless the checked fixed payload declares exactly three words.
        if let Some((payload, tail)) = input.0.split_first_chunk::<32>() {
            if u32::from_le_bytes(payload[16..20].try_into().unwrap()) == 3 {
                input.0 = tail;
                let location = object(payload.first_chunk().unwrap(), ObjectKind::UniformLocation);
                let transpose = u32::from_le_bytes(payload[12..16].try_into().unwrap()) != 0;
                let (words, _) = payload[20..32].as_chunks::<4>();
                core.set_uniform_typed(
                    location,
                    FloatList(Three),
                    transpose,
                    UniformInput::ListWords(words),
                );
                return Some(());
            }
        }
    }
    let location = input.object(ObjectKind::UniformLocation)?;
    match opcode {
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

// Keep the ordinary record until a second validated row actually matches.
#[derive(Clone, Copy)]
struct RunKey {
    indexed: bool,
    numbers: [f64; 4],
    artifact: u32,
    program: ObjectHandle,
    link: u64,
    fragment: Option<FragmentKey>,
    stride: usize,
}

#[derive(Default)]
struct RunReply {
    enabled: bool,
    range_enabled: bool,
    range: Option<[f64; 4]>,
    head: Option<(RunKey, usize, usize)>, // key, record start, first vertex bytes
    open: Option<OpenRun>,
    reset: bool,
}

struct OpenRun {
    start: usize,
    count_offset: usize,
    extra: u32,
}

impl RunReply {
    fn finish(&mut self, output: &mut [u8]) {
        self.head = None;
        if let Some(open) = self.open.take() {
            let length = u32::try_from(output.len() - open.start - 8).unwrap();
            output[open.start + 4..open.start + 8].copy_from_slice(&length.to_le_bytes());
            output[open.count_offset..open.count_offset + 4]
                .copy_from_slice(&open.extra.to_le_bytes());
            self.reset = true;
        }
    }

    fn append(&mut self, output: &mut Vec<u8>, vertex: &[u8]) -> Option<bool> {
        let open = self.open.as_mut()?;
        // A full run is closed by the caller and this row starts a full record.
        if open.extra + 1 >= MAX_RUN_ROWS
            || output.len() - open.start - 8 + vertex.len() > MAX_RUN_PAYLOAD
        {
            return None;
        }
        if output.try_reserve(vertex.len()).is_err() {
            return Some(false);
        }
        output.extend_from_slice(vertex);
        open.extra += 1;
        Some(true)
    }

    fn promote(
        &mut self,
        output: &mut Vec<u8>,
        snapshot: &DrawSnapshot<()>,
        vertex: &[u8],
        fragment: &[u8],
    ) -> Option<bool> {
        let (_, start, first_vertex) = self.head?;
        let capacity = draw_capacity(snapshot, vertex.len(), fragment.len(), 0)?
            .checked_add(vertex.len())?
            .checked_add(20)?;
        if capacity - 8 > MAX_RUN_PAYLOAD {
            return None;
        }
        if output.try_reserve(capacity).is_err() {
            return Some(false);
        }
        // The old record owns the first V row, even if its other groups were
        // references. Rebuild the template once from the current equal groups.
        let scratch = output.len();
        u32_value(output, DRAW_RUN);
        u32_value(output, 0);
        u32_value(output, 0);
        let vertex_start = encode_draw(output, snapshot, vertex, fragment, 0);
        let template_end = output.len();
        let template_len = u32::try_from(template_end - scratch - 12).unwrap();
        output[scratch + 8..scratch + 12].copy_from_slice(&template_len.to_le_bytes());
        output.copy_within(first_vertex..first_vertex + vertex.len(), vertex_start);
        u32_value(output, 0);
        u32_value(output, u32::try_from(vertex.len()).unwrap());
        output.extend_from_slice(vertex);
        let end = output.len();
        output.copy_within(scratch..end, start);
        output.truncate(start + end - scratch);
        self.open = Some(OpenRun {
            start,
            count_offset: start + template_end - scratch,
            extra: 1,
        });
        Some(true)
    }
}

fn publish_draw(
    core: &mut BufferCore,
    output: &mut Vec<u8>,
    owners: &mut Vec<ResourceOperation>,
    indexed: bool,
    numbers: [f64; 4],
    previous: &mut DrawReferences,
    run: &mut RunReply,
) -> bool {
    if run.open.is_some() {
        if let Some(vertex) = core.repeated_draw_vertex(indexed, numbers) {
            if let Some(ok) = run.append(output, vertex) {
                if !ok {
                    core.record_error(OUT_OF_MEMORY);
                }
                return ok;
            }
        }
        // A proof miss or capacity limit is resolved through the full planner.
        // It must advance validation even when the eventual draw is skipped.
        run.finish(output);
    }
    if !indexed && run.range.take().is_some_and(|last| last != numbers) {
        if let Some(repeat) = core.repeated_draw_range(false, numbers) {
            // Kind 7 references the ordinary anchor in this drain. A clean row
            // is just first/count; dirty rows append the exact linked V block.
            let vertex = if repeat.vertex_changed {
                repeat.vertex
            } else {
                &[]
            };
            run.finish(output);
            if !range_record(output, repeat.first, repeat.count, vertex) {
                core.record_error(OUT_OF_MEMORY);
                return false;
            }
            core.accept_repeated_draw();
            run.range = Some(numbers);
            return true;
        }
    }
    run.range = None;
    let texture_reference = (!previous.textures.is_empty())
        .then_some((&previous.texture_signature, previous.textures.as_slice()));
    let geometry_reference = previous
        .geometry_key
        .zip(previous.geometry.as_ref().map(|geometry| geometry.indices));
    let Some(PlannedDraw {
        mut snapshot,
        texture_hit,
        geometry_key,
        geometry_hit,
    }) = core.plan_draw(
        indexed,
        numbers,
        texture_reference,
        geometry_reference,
        &mut previous.attributes,
    )
    else {
        run.finish(output);
        return true;
    };
    let target = snapshot.target;
    if !core.prepare_color_write(&target) {
        run.finish(output);
        previous.attributes = snapshot.attributes;
        return true;
    }
    let fragment_key = if previous.enabled & COMPACT_FRAGMENT_UNIFORMS != 0 {
        FragmentKey::from_draw(&snapshot)
    } else {
        None
    };
    let (vertex, fragment, uniform_eligible) = if run.enabled {
        core.draw_run_uniforms(&snapshot)
    } else {
        let (vertex, fragment) = core.draw_uniforms(&snapshot);
        (vertex, fragment, false)
    };
    if run.enabled {
        let matches = run.head.is_some_and(|(key, _, _)| {
            geometry_hit
                && (texture_hit || previous.textures.is_empty() && snapshot.textures.is_empty())
                && key.indexed == indexed
                && key.numbers == numbers
                && key.artifact == snapshot.artifact_id
                && key.program == snapshot.program
                && key.link == snapshot.link_generation
                && key.stride == vertex.len()
                && key.fragment == fragment_key
                && uniform_eligible
                && BufferCore::canonical_run_numbers(indexed, numbers)
            // Surface/raster cannot change between these rows: every nonuniform
            // command closes the run. Sampler writes are covered by texture_hit.
        });
        let promote = matches;
        if !promote {
            run.finish(output);
        }
        if promote || run.reset {
            // plan_draw can omit hit groups. Lend owned descriptors to the full
            // encoder; restore them for normal reference tracking afterwards.
            if geometry_hit {
                std::mem::swap(
                    &mut snapshot.attributes,
                    &mut previous.geometry.as_mut().unwrap().attributes,
                );
            }
            if texture_hit {
                std::mem::swap(&mut snapshot.textures, &mut previous.textures);
            }
            if promote {
                let result = run.promote(output, &snapshot, vertex, fragment);
                if geometry_hit {
                    std::mem::swap(
                        &mut snapshot.attributes,
                        &mut previous.geometry.as_mut().unwrap().attributes,
                    );
                }
                if texture_hit {
                    std::mem::swap(&mut snapshot.textures, &mut previous.textures);
                }
                if let Some(ok) = result {
                    if ok {
                        core.arm_repeat_draw(indexed, numbers, &snapshot);
                    }
                    previous.attributes = snapshot.attributes;
                    if !ok {
                        core.record_error(OUT_OF_MEMORY);
                    }
                    return ok;
                }
                run.finish(output);
            }
        }
    }
    let flags = if run.reset {
        0
    } else {
        previous.flags(&snapshot, texture_hit, geometry_hit, fragment_key)
    };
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
    let start = output.len();
    let mut vertex_start = 0;
    record(output, 1, |bytes| {
        vertex_start = encode_draw(bytes, &snapshot, vertex, fragment, flags);
    });
    run.reset = false;
    if run.enabled
        && target.is_default
        && snapshot.mode == refral_core::TRIANGLES
        && snapshot.count > 0
        && uniform_eligible
        && !viewport_skips(&snapshot)
    {
        run.head = Some((
            RunKey {
                indexed,
                numbers,
                artifact: snapshot.artifact_id,
                program: snapshot.program,
                link: snapshot.link_generation,
                fragment: fragment_key,
                stride: vertex.len(),
            },
            start,
            vertex_start,
        ));
    }
    if run.range_enabled
        && !indexed
        && target.is_default
        && snapshot.mode == refral_core::TRIANGLES
        && snapshot.count > 0
        && !viewport_skips(&snapshot)
    {
        core.arm_repeat_draw(false, numbers, &snapshot);
        run.range = Some(numbers);
    }
    previous.fragment = fragment_key;
    previous.advance(snapshot, flags, geometry_key);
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

fn range_record(output: &mut Vec<u8>, first: u32, count: u32, vertex: &[u8]) -> bool {
    if output.try_reserve(16 + vertex.len()).is_err() {
        return false;
    }
    record(output, RANGE_REPEAT, |bytes| {
        u32_value(bytes, first);
        u32_value(bytes, count);
        bytes.extend_from_slice(vertex);
    });
    true
}

fn viewport_skips(snapshot: &DrawSnapshot<()>) -> bool {
    let [x, y, width, height] = snapshot.state.viewport;
    let (x, y, width, height) = (
        i64::from(x),
        i64::from(y),
        i64::from(width),
        i64::from(height),
    );
    width == 0
        || height == 0
        || x >= i64::from(snapshot.target.width)
        || y >= i64::from(snapshot.target.height)
        || x + width <= 0
        || y + height <= 0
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn range_records_have_exact_fifo_frames_and_omit_clean_vertex_bytes() {
        let mut output = Vec::new();
        assert!(range_record(&mut output, 3, 4, &[]));
        assert!(range_record(&mut output, 1, 2, &[9; 16]));
        let word = |i| u32::from_le_bytes(output[i..i + 4].try_into().unwrap());
        assert_eq!([word(0), word(4), word(8), word(12)], [7, 8, 3, 4]);
        assert_eq!([word(16), word(20), word(24), word(28)], [7, 24, 1, 2]);
        assert_eq!(&output[32..], &[9; 16]);
    }

    #[test]
    fn promotes_an_ordinary_head_and_patches_exact_bounds_at_capacity() {
        let mut output = Vec::new();
        let snapshot = DrawSnapshot {
            artifact_id: 1,
            mode: 4,
            program: ObjectHandle {
                kind: ObjectKind::Program,
                context_id: 1,
                slot: 1,
                generation: 1,
            },
            link_generation: 1,
            fragment_uniform_version: 3,
            state: refral_core::RasterState::default(),
            target: refral_core::TargetSnapshot {
                width: 16,
                height: 16,
                is_default: true,
                color: None,
                color_texture_opaque: false,
                color_renderbuffer: None,
                depth: None,
            },
            attributes: Vec::new(),
            vertex_count: 3,
            first: 0,
            count: 3,
            indices: None,
            vertex_uniforms: (),
            fragment_uniforms: (),
            textures: Vec::new(),
        };
        let mut start = 0;
        record(&mut output, 1, |bytes| {
            start = encode_draw(bytes, &snapshot, &[1; 16], &[7; 16], RASTER_REFERENCE);
        });
        let mut run = RunReply {
            enabled: true,
            head: Some((
                RunKey {
                    indexed: false,
                    numbers: [4.0, 0.0, 3.0, 0.0],
                    artifact: 1,
                    program: snapshot.program,
                    link: 1,
                    fragment: FragmentKey::from_draw(&snapshot),
                    stride: 16,
                },
                0,
                start,
            )),
            ..Default::default()
        };
        assert_eq!(
            run.promote(&mut output, &snapshot, &[2; 16], &[7; 16]),
            Some(true)
        );
        for _ in 2..MAX_RUN_ROWS {
            assert_eq!(run.append(&mut output, &[3; 16]), Some(true));
        }
        assert_eq!(run.append(&mut output, &[4; 16]), None);
        run.finish(&mut output);
        let word =
            |offset| u32::from_le_bytes(output[offset..offset + 4].try_into().unwrap()) as usize;
        let count = 12 + word(8);
        assert_eq!(word(0), DRAW_RUN as usize);
        assert_eq!(word(4) + 8, output.len());
        assert_eq!(word(16), 8); // Embedded snapshot flags zero.
        assert_eq!(&output[count - 40..count - 24], &[1; 16]);
        assert_eq!(&output[count - 20..count - 4], &[7; 16]);
        assert_eq!(word(count), MAX_RUN_ROWS as usize - 1);
        assert_eq!(word(count + 4), 16);
        assert_eq!(&output[count + 8..count + 24], &[2; 16]);
        assert_eq!(&output[output.len() - 16..], &[3; 16]);
        assert!(run.reset);
        assert!(run.head.is_none() && run.open.is_none());
    }

    #[test]
    fn local_fixed_lists_use_exact_framing_and_validate_generation() {
        let mut core = BufferCore::new(18, 1024).unwrap();
        for (opcode, width) in [
            (UNIFORM_3FV_LOCAL, 3),
            (UNIFORM_4FV_LOCAL, 4),
            (UNIFORM_MATRIX_3FV_LOCAL, 9),
            (UNIFORM_MATRIX_4FV_LOCAL, 16),
        ] {
            let mut payload = vec![0; 8 + width * 4];
            for size in 0..payload.len() {
                assert_eq!(
                    uniform(&mut core, &mut Input(&payload[..size]), opcode),
                    None
                );
            }
            payload.extend_from_slice(&DRAW_ARRAYS.to_le_bytes());
            let mut input = Input(&payload);
            assert_eq!(uniform(&mut core, &mut input, opcode), Some(()));
            assert_eq!(input.u32(), Some(DRAW_ARRAYS));
            assert_eq!(core.get_error(), 0);
            // A non-null handle with no matching slot or generation is rejected.
            payload[0] = 1;
            payload[4] = 1;
            assert_eq!(uniform(&mut core, &mut Input(&payload), opcode), Some(()));
            assert_eq!(core.get_error(), refral_core::INVALID_OPERATION);
        }
    }

    #[test]
    fn fixed_payloads_respect_exact_lengths_and_do_not_consume_the_next_opcode() {
        let mut core = BufferCore::new(18, 1024).unwrap();
        let numbers =
            [4.0_f64, -0.0, 0x1403 as f64, 0x2_0000_0004_u64 as f64].map(f64::to_le_bytes);
        let mut draw = numbers.as_flattened().to_vec();
        draw.extend_from_slice(&UNIFORM_1F.to_le_bytes());
        for size in 0..32 {
            assert!(Input(&draw[..size]).numbers().is_none());
        }
        let mut input = Input(&draw);
        assert_eq!(input.numbers().unwrap().map(f64::to_le_bytes), numbers);
        assert_eq!(input.u32(), Some(UNIFORM_1F));
        let mut scalar = vec![0; 12];
        scalar.extend_from_slice(&(-0.0_f64).to_le_bytes());
        let mut vec3 = vec![0; 16];
        vec3.extend_from_slice(&3u32.to_le_bytes());
        vec3.extend_from_slice(
            [0x7fa12345_u32, 0x80000000, 0xffc01234]
                .map(u32::to_le_bytes)
                .as_flattened(),
        );
        for (opcode, payload) in [(UNIFORM_1F, scalar), (UNIFORM_3FV, vec3)] {
            for size in 0..payload.len() {
                assert_eq!(
                    uniform(&mut core, &mut Input(&payload[..size]), opcode),
                    None
                );
            }
            let mut full = payload;
            full.extend_from_slice(&DRAW_ARRAYS.to_le_bytes());
            let mut input = Input(&full);
            assert_eq!(uniform(&mut core, &mut input, opcode), Some(()));
            assert_eq!(input.u32(), Some(DRAW_ARRAYS));
            assert_eq!(core.get_error(), 0); // Null location is a no-op.
        }
        for count in [0_u32, 1, 2, 4, 6] {
            let mut payload = vec![0; 16];
            payload.extend_from_slice(&count.to_le_bytes());
            payload.resize(20 + count as usize * 4, 0);
            payload.extend_from_slice(&DRAW_ELEMENTS.to_le_bytes());
            let mut input = Input(&payload);
            assert_eq!(uniform(&mut core, &mut input, UNIFORM_3FV), Some(()));
            assert_eq!(input.u32(), Some(DRAW_ELEMENTS));
        }
    }
}
