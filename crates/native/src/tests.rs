use super::*;

#[derive(Debug, Clone, PartialEq)]
enum Event {
    Draw {
        artifact: u32,
        first: u32,
        count: u32,
        offset: usize,
        version: u64,
        input: Vec<u8>,
        vertex: Vec<u8>,
    },
    Repeat(Vec<u8>),
    Clear([f32; 4]),
    Barrier(u32),
    Read([u32; 4]),
}
#[derive(Default)]
struct Recording {
    events: Vec<Event>,
    decline_repeat: bool,
    fail_draw: bool,
}
unsafe extern "C" fn draw(p: *mut c_void, d: *const RfDrawPlan) -> u32 {
    let (rec, d) = unsafe { (&mut *p.cast::<Recording>(), &*d) };
    if rec.fail_draw {
        return DEVICE_FAILED;
    }
    let attrs = unsafe { view(d.attributes, d.attribute_count) }.unwrap();
    let input = attrs
        .first()
        .map(|a| unsafe { a.buffer.bytes.bytes().unwrap().to_vec() })
        .unwrap_or_default();
    rec.events.push(Event::Draw {
        artifact: d.artifact,
        first: d.first,
        count: d.count,
        offset: d.index_offset,
        version: attrs.first().map_or(0, |a| a.buffer.content_version),
        input,
        vertex: unsafe { d.vertex.bytes().unwrap().to_vec() },
    });
    OK
}
unsafe extern "C" fn repeat(p: *mut c_void, v: RfBytes) -> u32 {
    let rec = unsafe { &mut *p.cast::<Recording>() };
    if rec.decline_repeat {
        return UNSUPPORTED;
    }
    rec.events
        .push(Event::Repeat(unsafe { v.bytes().unwrap().to_vec() }));
    OK
}
unsafe extern "C" fn clear(p: *mut c_void, c: *const RfClearPlan) -> u32 {
    unsafe { &mut *p.cast::<Recording>() }
        .events
        .push(Event::Clear(unsafe { (*c).color }));
    OK
}
unsafe extern "C" fn barrier(p: *mut c_void, reason: u32) -> u32 {
    unsafe { &mut *p.cast::<Recording>() }
        .events
        .push(Event::Barrier(reason));
    OK
}
unsafe extern "C" fn read(p: *mut c_void, r: *const RfReadPlan, data: *mut u8, len: usize) -> u32 {
    let (rec, r) = unsafe { (&mut *p.cast::<Recording>(), &*r) };
    rec.events.push(Event::Read([r.x, r.y, r.width, r.height]));
    for (j, pixel) in unsafe { slice::from_raw_parts_mut(data, len) }
        .chunks_exact_mut(4)
        .enumerate()
    {
        pixel.copy_from_slice(&[r.x as u8, (r.y + j as u32 / r.width) as u8, 0, 255]);
    }
    OK
}

struct Harness {
    ctx: *mut RfContext,
    rec: Box<Recording>,
}
impl Harness {
    fn new(id: u32) -> Self {
        let mut rec = Box::<Recording>::default();
        let vtable = RfExecutorV1 {
            abi_version: 1,
            struct_bytes: mem::size_of::<RfExecutorV1>() as u32,
            host: (&mut *rec as *mut Recording).cast(),
            accept_draw: Some(draw),
            accept_repeat: Some(repeat),
            accept_clear: Some(clear),
            barrier: Some(barrier),
            read: Some(read),
        };
        let ctx = unsafe {
            rf_native_create(
                &RfContextOptions {
                    context_id: id,
                    width: 16,
                    height: 12,
                    alpha: 1,
                    depth: 1,
                    attribute_limit: 16,
                    buffer_limit: 1024,
                },
                &vtable,
            )
        };
        assert!(!ctx.is_null());
        Self { ctx, rec }
    }
    fn render(&self, op: &str, args: &[RfValue]) -> (u32, RfValue) {
        // Capture scalar/handle only. The data pointer is borrowed by the reply
        // callback and must not be dereferenced after invoke returns.
        unsafe extern "C" fn output(p: *mut c_void, v: *const RfValue) {
            let mut v = unsafe { *v };
            v.data = std::ptr::null();
            unsafe { *p.cast::<RfValue>() = v };
        }
        let mut result = RfValue::default();
        let status = unsafe {
            rf_native_invoke(
                self.ctx,
                op.as_bytes().into(),
                args.as_ptr(),
                args.len(),
                Some(output),
                (&mut result as *mut RfValue).cast(),
            )
        };
        (status, result)
    }
    fn op(&self, op: &str, args: &[RfValue]) -> RfValue {
        let (status, value) = self.render(op, args);
        assert_eq!(status, OK, "{op}");
        value
    }
    fn error(&self) -> u32 {
        self.op("getError", &[]).number as u32
    }
    fn set(&self, loc: RfValue, value: f64) {
        assert_eq!(
            unsafe { rf_native_uniform1f(self.ctx, loc.handle, value) },
            OK
        );
    }
    fn array(&self, first: i32, count: i32) -> u32 {
        unsafe { rf_native_draw_arrays(self.ctx, TRIANGLES, first, count) }
    }
    fn scalar_program(&self, id: u32) -> (RfValue, RfValue) {
        let program = self.op("createProgram", &[]);
        self.commit_program(program, id, true);
        self.op("useProgram", &[program]);
        let name = ['x' as u16];
        let location = self.op(
            "getUniformLocation",
            &[program, RfValue::range(UTF16, &name)],
        );
        assert_eq!(location.tag, HANDLE);
        (program, location)
    }
    fn commit_program(&self, program: RfValue, artifact: u32, ok: bool) {
        // A recording compiler commits known reflection, independently of
        // native GPU and compiler services.
        let core = unsafe { &mut (*self.ctx).core };
        let Reply::Link(req) = core.prepare_link(program.handle.object()) else {
            panic!()
        };
        let attr = RfVariable {
            name: b"position".as_slice().into(),
            ty: FLOAT_VEC2,
            size: 1,
            location: 0,
            vertex_offset: u64::MAX,
            fragment_offset: u64::MAX,
            array_stride: 0,
            matrix_stride: 0,
        };
        let uniform = RfVariable {
            name: b"x".as_slice().into(),
            ty: FLOAT,
            size: 1,
            location: 0,
            vertex_offset: 0,
            fragment_offset: u64::MAX,
            array_stride: 0,
            matrix_stride: 0,
        };
        let layout = RfLayout {
            attributes: &attr,
            uniforms: &uniform,
            attribute_count: 1,
            uniform_count: 1,
            vertex_bytes: 16,
            fragment_bytes: 0,
        };
        unsafe extern "C" fn committed(p: *mut c_void, v: *const RfValue) {
            unsafe { *p.cast::<bool>() = (*v).tag == BOOL && (*v).number == 1.0 };
        }
        let mut accepted = false;
        let send = |accepted: &mut bool| unsafe {
            rf_native_commit(
                self.ctx,
                1,
                program.handle,
                req.request_id,
                artifact,
                ok.into(),
                b"recorded link".as_slice().into(),
                &layout,
                Some(committed),
                (accepted as *mut bool).cast(),
            )
        };
        assert_eq!(send(&mut accepted), OK);
        assert!(accepted);
        assert_eq!(send(&mut accepted), OK);
        assert!(!accepted, "a request id is accepted exactly once");
    }
    fn vertices(&self, bytes: &[u8]) -> RfValue {
        let b = self.op("createBuffer", &[]);
        self.op("bindBuffer", &[RfValue::number(ARRAY_BUFFER), b]);
        self.op(
            "bufferData",
            &[
                RfValue::number(ARRAY_BUFFER),
                RfValue::range(BYTES, bytes),
                RfValue::number(STATIC_DRAW),
            ],
        );
        self.op(
            "vertexAttribPointer",
            &[
                RfValue::number(0),
                RfValue::number(2),
                RfValue::number(FLOAT),
                RfValue::boolean(false),
                RfValue::number(0),
                RfValue::number(0),
            ],
        );
        self.op("enableVertexAttribArray", &[RfValue::number(0)]);
        b
    }
}
impl Drop for Harness {
    fn drop(&mut self) {
        unsafe { rf_native_drop(self.ctx) };
    }
}

#[test]
fn snapshots_uploads_uniform_rows_ranges_and_order() {
    let mut h = Harness::new(1);
    let (_, location) = h.scalar_program(42);
    let mut bytes = [11; 48];
    let _ = h.vertices(&bytes);
    bytes.fill(99);
    h.rec.events.clear();
    h.set(location, 0.25);
    assert_eq!(h.array(0, 3), OK);
    h.set(location, 0.5);
    assert_eq!(h.array(0, 3), OK);
    assert_eq!(h.array(3, 3), OK);
    h.op(
        "bufferSubData",
        &[
            RfValue::number(ARRAY_BUFFER),
            RfValue::number(0),
            RfValue::range(BYTES, &bytes[..8]),
        ],
    );
    bytes.fill(200);
    assert_eq!(h.array(0, 3), OK);
    h.op(
        "clearColor",
        &[
            RfValue::number(1),
            RfValue::number(0),
            RfValue::number(0),
            RfValue::number(1),
        ],
    );
    h.op("clear", &[RfValue::number(0x4000)]);
    h.op("flush", &[]);
    assert_eq!(h.error(), NO_ERROR);
    let events: Vec<_> = h
        .rec
        .events
        .iter()
        .filter(|e| !matches!(e, Event::Barrier(BREAK)))
        .collect();
    let value = |row: &[u8]| f32::from_le_bytes(row[..4].try_into().unwrap());
    match events.as_slice() {
        [Event::Draw {
            artifact: 42,
            first: 0,
            count: 3,
            vertex: first,
            input,
            version,
            ..
        }, Event::Repeat(second), Event::Draw {
            first: 3,
            count: 3,
            vertex: third,
            ..
        }, Event::Draw {
            first: 0,
            vertex: last,
            input: changed,
            version: newer,
            ..
        }, Event::Clear(color), Event::Barrier(FLUSH)] => {
            assert_eq!(
                [value(first), value(second), value(third), value(last)],
                [0.25, 0.5, 0.5, 0.5]
            );
            assert_eq!(*input, vec![11; 48]);
            assert_eq!(&changed[..9], &[99, 99, 99, 99, 99, 99, 99, 99, 11]);
            assert!(newer > version);
            assert_eq!(*color, [1.0, 0.0, 0.0, 1.0]);
        }
        other => panic!("{other:?}"),
    }
}

#[test]
fn checked_handles_relink_and_draw_errors_interrupt_repeat() {
    let mut a = Harness::new(1);
    let b = Harness::new(2);
    let (program, loc) = a.scalar_program(42);
    let (_, foreign) = b.scalar_program(61);
    let buffer = a.vertices(&[0; 48]);
    assert_eq!(a.array(0, 3), OK);
    a.set(foreign, 1.0);
    assert_eq!(a.error(), INVALID_OPERATION);
    a.set(buffer, 1.0);
    assert_eq!(a.error(), INVALID_OPERATION);
    a.commit_program(program, 43, true);
    a.set(loc, 1.0);
    assert_eq!(a.error(), INVALID_OPERATION);
    assert_eq!(a.array(0, 3), OK);
    assert_eq!(a.array(40, 3), OK);
    assert_eq!(a.error(), INVALID_OPERATION);
    assert_eq!(a.array(0, 3), OK);
    let draws = a
        .rec
        .events
        .iter()
        .filter(|e| matches!(e, Event::Draw { .. }))
        .count();
    assert_eq!(draws, 3);
    assert!(!a.rec.events.iter().any(|e| matches!(e, Event::Repeat(_))));
    a.commit_program(program, 44, false);
    assert_eq!(
        a.op("getProgramParameter", &[program, RfValue::number(0x8b82)])
            .number,
        0.0
    );
    assert_eq!(a.array(0, 3), OK);
    assert_eq!(a.error(), INVALID_OPERATION);
    assert_eq!(b.error(), NO_ERROR);
    a.rec.fail_draw = true;
    a.commit_program(program, 45, true);
    assert_eq!(a.array(0, 3), DEVICE_FAILED);
    assert_eq!(a.error(), CONTEXT_LOST_WEBGL);
}

#[test]
fn index_validation_and_optional_repeat_decline_fall_back() {
    let mut h = Harness::new(1);
    let (_, loc) = h.scalar_program(7);
    h.vertices(&[0; 48]);
    let index = h.op("createBuffer", &[]);
    let target = RfValue::number(ELEMENT_ARRAY_BUFFER);
    h.op("bindBuffer", &[target, index]);
    h.op(
        "bufferData",
        &[
            target,
            RfValue::range(BYTES, &[0_u8, 0, 1, 2, 3, 4, 5]),
            RfValue::number(STATIC_DRAW),
        ],
    );
    let submit = |ty, off| unsafe { rf_native_draw_elements(h.ctx, TRIANGLES, 3, ty, off) };
    h.rec.decline_repeat = true;
    h.set(loc, 0.75);
    assert_eq!(submit(0x1401, 1.0), OK);
    assert_eq!(submit(0x1401, 1.0), OK);
    assert_eq!(submit(0x1403, 1.0), OK);
    assert_eq!(h.error(), INVALID_OPERATION);
    assert_eq!(submit(FLOAT, 0.0), OK);
    assert_eq!(h.error(), INVALID_ENUM);
    assert_eq!(
        h.rec
            .events
            .iter()
            .filter(|e| matches!(e, Event::Draw { offset: 1, .. }))
            .count(),
        2
    );
}

#[test]
fn read_regions_are_borrowed_only_until_synchronous_return() {
    let h = Harness::new(1);
    let mut data = [13_u8; 20];
    let read_region = |data: &mut [u8], x| unsafe {
        rf_native_read(h.ctx, x, 3, 2, 2, data.as_mut_ptr(), data.len())
    };
    assert_eq!(read_region(&mut data, 2), OK);
    assert_eq!(
        data,
        [2, 3, 0, 255, 2, 3, 0, 255, 2, 4, 0, 255, 2, 4, 0, 255, 13, 13, 13, 13]
    );
    assert_eq!(read_region(&mut data, 15), INVALID_ABI);
    assert_eq!(
        h.rec.events,
        [Event::Barrier(BREAK), Event::Read([2, 3, 2, 2])]
    );
}

#[test]
fn version_layout_negotiation_is_portable() {
    assert_eq!(rf_native_abi_version(), 1);
    let count = unsafe { rf_native_layout(std::ptr::null_mut(), 0) };
    let mut layout = vec![0; count];
    assert_eq!(
        unsafe { rf_native_layout(layout.as_mut_ptr(), count) },
        count
    );
    assert_eq!(
        &layout[0..4],
        &[
            mem::size_of::<RfBytes>() as u32,
            mem::align_of::<RfBytes>() as u32,
            0,
            mem::offset_of!(RfBytes, len) as u32
        ]
    );
}
