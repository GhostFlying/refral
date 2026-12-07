//! Fixed-size little-endian FIFO shared with packages/node/src/batch.ts.
//! Only the VAO acknowledgement word is written back to the caller.
use super::*;

const SIZES: [usize; 41] = [
    0, 24, 24, 40, 32, 32, 56, 88, 16, 24, 24, 24, 24, 16, 8, 8, 8, 8, 8, 8, 16, 8, 8, 24, 24, 8,
    32, 8, 8, 24, 8, 24, 16, 24, 8, 8, 8, 16, 16, 24, 16,
];

struct Record<'a>(&'a [u8]);
impl Record<'_> {
    fn u32(&self, p: usize) -> u32 {
        u32::from_le_bytes(self.0[p..p + 4].try_into().unwrap())
    }
    fn i32(&self, p: usize) -> i32 {
        self.u32(p) as i32
    }
    fn f64(&self, p: usize) -> f64 {
        f64::from_le_bytes(self.0[p..p + 8].try_into().unwrap())
    }
    fn floats<const N: usize>(&self, p: usize) -> [f32; N] {
        std::array::from_fn(|i| f32::from_bits(self.u32(p + i * 4)))
    }
    fn handle(&self, kind: ObjectKind) -> Option<ObjectHandle> {
        let (owner, slot, generation) = (self.u32(4), self.u32(8), self.u32(12));
        (owner | slot | generation != 0).then_some(ObjectHandle {
            kind,
            context_id: owner,
            slot,
            generation,
        })
    }
    fn number(&self, p: usize) -> Argument {
        Argument::Number(self.u32(p).into())
    }
    fn signed(&self, p: usize) -> Argument {
        Argument::Number(self.i32(p).into())
    }
    fn float(&self, p: usize) -> Argument {
        Argument::Number(f32::from_bits(self.u32(p)).into())
    }
}

// These are the same per-operation barriers and core setters as normalized
// rf_native_invoke. The transport drain itself never ends a run or submits.
fn state(ctx: &mut RfContext, op: &str, args: &[Argument]) -> u32 {
    let status = ctx.barrier(BREAK);
    if status != OK {
        return status;
    }
    let reply = ctx.core.render_invoke(op, args);
    ctx.publish_reply(reply, Output(None, std::ptr::null_mut()))
}

fn uniform(ctx: &mut RfContext, r: &Record<'_>, op: u8) -> u32 {
    let location = r.handle(ObjectKind::UniformLocation);
    let (setter, input) = match op {
        1 => (
            UniformSetter::Float(UniformWidth::One),
            UniformInput::Scalar([r.f64(16), 0.0, 0.0, 0.0]),
        ),
        2 => (
            UniformSetter::Int(UniformWidth::One),
            UniformInput::Scalar([r.i32(16).into(), 0.0, 0.0, 0.0]),
        ),
        3 => (
            UniformSetter::Float(UniformWidth::Three),
            UniformInput::Scalar([r.f64(16), r.f64(24), r.f64(32), 0.0]),
        ),
        _ => unreachable!(),
    };
    let reply = ctx.core.set_uniform_typed(location, setter, false, input);
    if op == 3 {
        ctx.publish_reply(reply, Output(None, std::ptr::null_mut()))
    } else {
        OK
    }
}

fn uniform_list<const N: usize>(
    ctx: &mut RfContext,
    r: &Record<'_>,
    setter: UniformSetter,
    matrix: bool,
) -> u32 {
    let values = r.floats::<N>(if matrix { 20 } else { 16 });
    ctx.core.set_uniform_typed(
        r.handle(ObjectKind::UniformLocation),
        setter,
        matrix && r.u32(16) != 0,
        UniformInput::Floats(&values),
    );
    OK
}

fn object_arg(r: &Record<'_>, kind: ObjectKind) -> Argument {
    r.handle(kind).map_or(Argument::Null, Argument::Handle)
}

fn execute(ctx: &mut RfContext, op: u8, bytes: &mut [u8]) -> u32 {
    let r = Record(bytes);
    match op {
        1..=3 => uniform(ctx, &r, op),
        4 => uniform_list::<3>(
            ctx,
            &r,
            UniformSetter::FloatList(UniformWidth::Three),
            false,
        ),
        5 => uniform_list::<4>(ctx, &r, UniformSetter::FloatList(UniformWidth::Four), false),
        6 => uniform_list::<9>(ctx, &r, UniformSetter::Matrix3, true),
        7 => uniform_list::<16>(ctx, &r, UniformSetter::Matrix4, true),
        8 => ctx.draw(
            false,
            [r.u32(4).into(), r.i32(8).into(), r.i32(12).into(), 0.0],
        ),
        9 => ctx.draw(
            true,
            [
                r.u32(4).into(),
                r.i32(8).into(),
                r.u32(12).into(),
                r.f64(16),
            ],
        ),
        10 => {
            let status = ctx.barrier(BREAK);
            if status != OK {
                return status;
            }
            ctx.core.bind_buffer(
                r.u32(16),
                r.handle(ObjectKind::Buffer).map(|h| BufferHandle {
                    context_id: h.context_id,
                    slot: h.slot,
                    generation: h.generation,
                }),
            );
            ctx.publish_reply(Reply::Null, Output(None, std::ptr::null_mut()))
        }
        11 => state(
            ctx,
            "bindTexture",
            &[r.number(16), object_arg(&r, ObjectKind::Texture)],
        ),
        12 => {
            let status = ctx.barrier(BREAK);
            if status != OK {
                return status;
            }
            let reply = ctx.core.render_invoke(
                "bindVertexArrayOES",
                &[object_arg(&r, ObjectKind::VertexArray)],
            );
            let accepted = matches!(reply, Reply::Boolean(true));
            let status = ctx.publish_reply(reply, Output(None, std::ptr::null_mut()));
            if status == OK {
                bytes[16..20].copy_from_slice(&u32::from(accepted).to_le_bytes());
            }
            status
        }
        13 => state(ctx, "useProgram", &[object_arg(&r, ObjectKind::Program)]),
        14 => state(ctx, "activeTexture", &[r.number(4)]),
        15 => state(ctx, "enable", &[r.number(4)]),
        16 => state(ctx, "disable", &[r.number(4)]),
        17 => state(ctx, "depthMask", &[Argument::Boolean(r.u32(4) != 0)]),
        18 => {
            let bits = r.u32(4);
            let args = [1, 2, 4, 8].map(|bit| Argument::Boolean(bits & bit != 0));
            state(ctx, "colorMask", &args)
        }
        19 => state(ctx, "depthFunc", &[r.number(4)]),
        20 => state(ctx, "blendFunc", &[r.number(4), r.number(8)]),
        21 => state(ctx, "cullFace", &[r.number(4)]),
        22 => state(ctx, "frontFace", &[r.number(4)]),
        23 | 24 => {
            let args = [4, 8, 12, 16].map(|p| Argument::Number(r.i32(p).into()));
            state(ctx, if op == 23 { "viewport" } else { "scissor" }, &args)
        }
        25 => state(ctx, "clear", &[r.number(4)]),
        26 => state(
            ctx,
            "vertexAttribPointer",
            &[
                r.number(4),
                r.signed(8),
                r.number(12),
                Argument::Boolean(r.u32(16) != 0),
                r.signed(20),
                Argument::Number(r.f64(24)),
            ],
        ),
        27 => state(ctx, "enableVertexAttribArray", &[r.number(4)]),
        28 => state(ctx, "disableVertexAttribArray", &[r.number(4)]),
        29 => state(
            ctx,
            "bindFramebuffer",
            &[r.number(16), object_arg(&r, ObjectKind::Framebuffer)],
        ),
        30 => state(ctx, "blendEquation", &[r.number(4)]),
        31 => state(
            ctx,
            "blendFuncSeparate",
            &[4, 8, 12, 16].map(|p| r.number(p)),
        ),
        32 => state(ctx, "blendEquationSeparate", &[r.number(4), r.number(8)]),
        33 | 39 => state(
            ctx,
            if op == 33 { "clearColor" } else { "blendColor" },
            &[4, 8, 12, 16].map(|p| r.float(p)),
        ),
        34 => state(ctx, "clearDepth", &[r.float(4)]),
        35 => state(ctx, "clearStencil", &[r.signed(4)]),
        36 => state(ctx, "stencilMask", &[r.number(4)]),
        37 | 38 => state(
            ctx,
            if op == 37 {
                "polygonOffset"
            } else {
                "depthRange"
            },
            &[r.float(4), r.float(8)],
        ),
        40 => {
            let (slot, generation) = (r.u32(4), r.u32(8));
            let location = (slot | generation != 0).then_some(ObjectHandle {
                kind: ObjectKind::UniformLocation,
                context_id: ctx.core.context_id(),
                slot,
                generation,
            });
            ctx.core.set_uniform_typed(
                location,
                UniformSetter::Float(UniformWidth::One),
                false,
                UniformInput::Scalar([f32::from_bits(r.u32(12)).into(), 0., 0., 0.]),
            );
            OK
        }
        _ => unreachable!(),
    }
}

/// Consume the supplied prefix synchronously. The caller supplies a writable,
/// exclusively borrowed byte span for this call. A malformed record stops the
/// drain with INVALID_ABI, without undoing already consumed records.
#[no_mangle]
pub unsafe extern "C" fn rf_native_drain_batch(
    context: *mut RfContext,
    data: *mut u8,
    len: usize,
) -> u32 {
    let Some(ctx) = (unsafe { context.as_mut() }) else {
        return INVALID_ABI;
    };
    if len == 0 {
        return OK;
    }
    if data.is_null() || len > isize::MAX as usize {
        return INVALID_ABI;
    }
    let mut remaining = unsafe { std::slice::from_raw_parts_mut(data, len) };
    let mut result = OK;
    while !remaining.is_empty() {
        let Some(header) = remaining.first_chunk::<4>() else {
            return INVALID_ABI;
        };
        let opcode = u32::from_le_bytes(*header);
        let Some(&size) = SIZES.get(opcode as usize).filter(|&&size| size != 0) else {
            return INVALID_ABI;
        };
        let Some((record, tail)) = remaining.split_at_mut_checked(size) else {
            return INVALID_ABI;
        };
        match execute(ctx, opcode as u8, record) {
            OK => {}
            // The core has already marked loss and rolled back any rejected
            // work. Later records now take the same lost paths as direct calls.
            DEVICE_FAILED => result = DEVICE_FAILED,
            status => return status,
        }
        remaining = tail;
    }
    result
}
