use super::*;

#[derive(Debug, Clone, PartialEq)]
struct Sample {
    cube: bool,
    min_filter: u32,
    images: Vec<RfTextureVersion>,
}

#[derive(Debug, Clone, PartialEq)]
enum Event {
    Draw {
        artifact: u32,
        mode: u32,
        attributes: Vec<(u32, u32, bool, [f32; 4])>,
        first: u32,
        count: u32,
        offset: usize,
        version: u64,
        input: Vec<u8>,
        vertex: Vec<u8>,
        index: Vec<u8>,
        index_type: u32,
        index_versions: (u64, u64),
        samples: Vec<Sample>,
        sampled_previous: bool,
        fragment: Vec<u8>,
        fragment_adjacent: bool,
        geometry_adjacent: bool,
        target: RfTarget,
        raster: Box<RfRaster>,
    },
    Resource {
        kind: u32,
        version: RfTextureVersion,
        previous: RfTextureVersion,
        extent: [u32; 4],
        source_origin: [i32; 2],
        source: RfTarget,
        data: Vec<u8>,
    },
    Repeat {
        first: u32,
        count: u32,
        vertex: Vec<u8>,
        changed: bool,
    },
    Clear([f32; 4], RfTarget, u32),
    Barrier(u32),
    Read([u32; 4], RfTarget),
}
#[derive(Default)]
struct Recording {
    events: Vec<Event>,
    decline_repeat: bool,
    fail_draw: bool,
    reject_draw: bool,
    reject_clear: bool,
    fail_resource: bool,
    fail_fence: bool,
    fail_read: bool,
}
unsafe extern "C" fn draw(p: *mut c_void, d: *const RfDrawPlan) -> u32 {
    let (rec, d) = unsafe { (&mut *p.cast::<Recording>(), &*d) };
    if rec.fail_draw {
        return DEVICE_FAILED;
    }
    if rec.reject_draw {
        return ALLOCATION_FAILED;
    }
    let attrs = unsafe { view(d.attributes, d.attribute_count) }.unwrap();
    let input = attrs
        .first()
        .map(|a| unsafe { a.buffer.bytes.bytes().unwrap().to_vec() })
        .unwrap_or_default();
    rec.events.push(Event::Draw {
        artifact: d.artifact,
        mode: d.mode,
        attributes: attrs
            .iter()
            .map(|a| {
                (
                    a.location,
                    a.shader_type,
                    a.buffer.handle.kind != 0,
                    a.constant,
                )
            })
            .collect(),
        first: d.first,
        count: d.count,
        offset: d.index_offset,
        version: attrs.first().map_or(0, |a| a.buffer.content_version),
        input,
        vertex: unsafe { d.vertex.bytes().unwrap().to_vec() },
        index: unsafe { d.index.bytes.bytes().unwrap().to_vec() },
        index_type: d.index_type,
        index_versions: (d.index.storage_generation, d.index.content_version),
        samples: unsafe { view(d.sampled, d.sampled_count) }
            .unwrap()
            .iter()
            .map(|s| Sample {
                cube: s.cube != 0,
                min_filter: s.min_filter,
                images: unsafe { view(s.images, s.image_count) }.unwrap().to_vec(),
            })
            .collect(),
        sampled_previous: d.sampled_previous != 0,
        fragment: unsafe { d.fragment.bytes().unwrap().to_vec() },
        fragment_adjacent: d.fragment_adjacent != 0,
        geometry_adjacent: d.geometry_adjacent != 0,
        target: d.target,
        raster: Box::new(d.raster),
    });
    OK
}
unsafe extern "C" fn resource(p: *mut c_void, r: *const RfResourceOp) -> u32 {
    let (rec, r) = unsafe { (&mut *p.cast::<Recording>(), &*r) };
    rec.events.push(Event::Resource {
        kind: r.kind,
        version: r.version,
        previous: r.previous,
        extent: [r.x, r.y, r.width, r.height],
        source_origin: [r.source_x, r.source_y],
        source: r.source,
        data: unsafe { r.data.bytes().unwrap().to_vec() },
    });
    if rec.fail_resource {
        ALLOCATION_FAILED
    } else {
        OK
    }
}
unsafe extern "C" fn repeat(p: *mut c_void, d: *const RfRepeatDraw) -> u32 {
    let (rec, d) = unsafe { (&mut *p.cast::<Recording>(), &*d) };
    if rec.decline_repeat {
        return UNSUPPORTED;
    }
    rec.events.push(Event::Repeat {
        first: d.first,
        count: d.count,
        vertex: unsafe { d.vertex.bytes().unwrap().to_vec() },
        changed: d.vertex_changed != 0,
    });
    OK
}
unsafe extern "C" fn clear(p: *mut c_void, c: *const RfClearPlan) -> u32 {
    let (rec, c) = unsafe { (&mut *p.cast::<Recording>(), &*c) };
    if rec.reject_clear {
        return ALLOCATION_FAILED;
    }
    rec.events.push(Event::Clear(c.color, c.target, c.stencil));
    OK
}
unsafe extern "C" fn barrier(p: *mut c_void, reason: u32) -> u32 {
    let rec = unsafe { &mut *p.cast::<Recording>() };
    rec.events.push(Event::Barrier(reason));
    if reason == FINISH && rec.fail_fence {
        DEVICE_FAILED
    } else {
        OK
    }
}
unsafe extern "C" fn read(p: *mut c_void, r: *const RfReadPlan, data: *mut u8, len: usize) -> u32 {
    let (rec, r) = unsafe { (&mut *p.cast::<Recording>(), &*r) };
    rec.events
        .push(Event::Read([r.x, r.y, r.width, r.height], r.target));
    if rec.fail_read {
        return DEVICE_FAILED;
    }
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
        Self::with_capabilities(id, false, false)
    }
    fn with_capabilities(id: u32, float32: bool, depth_clip: bool) -> Self {
        let mut rec = Box::<Recording>::default();
        let vtable = RfExecutorV1 {
            abi_version: VERSION,
            struct_bytes: mem::size_of::<RfExecutorV1>() as u32,
            host: (&mut *rec as *mut Recording).cast(),
            accept_draw: Some(draw),
            accept_repeat: Some(repeat),
            accept_clear: Some(clear),
            barrier: Some(barrier),
            read: Some(read),
            publish_resource: Some(resource),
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
                    texture_dimension: 1024,
                    float32_filterable: float32.into(),
                    buffer_limit: 1024,
                    stencil: 0,
                    depth_clip_control: depth_clip.into(),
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
            samplers: std::ptr::null(),
            sampler_count: 0,
        };
        self.commit_program_layout(program, artifact, ok, &layout);
    }
    fn commit_program_layout(&self, program: RfValue, artifact: u32, ok: bool, layout: &RfLayout) {
        // A recording compiler commits known reflection, independently of
        // native GPU and compiler services.
        let core = unsafe { &mut (*self.ctx).core };
        let Reply::Link(req) = core.prepare_link(program.handle.object()) else {
            panic!()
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
                layout,
                Some(committed),
                (accepted as *mut bool).cast(),
            )
        };
        assert_eq!(send(&mut accepted), OK);
        assert!(accepted);
        assert_eq!(send(&mut accepted), OK);
        assert!(!accepted, "a request id is accepted exactly once");
    }
    fn sampler_program(&self, sampler_type: u32) -> (RfValue, RfValue, RfValue) {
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
            name: b"color".as_slice().into(),
            ty: FLOAT_VEC4,
            size: 1,
            location: 0,
            vertex_offset: u64::MAX,
            fragment_offset: 0,
            array_stride: 0,
            matrix_stride: 0,
        };
        let vertex = RfVariable {
            name: b"scale".as_slice().into(),
            ty: FLOAT,
            size: 1,
            location: 0,
            vertex_offset: 0,
            fragment_offset: u64::MAX,
            array_stride: 0,
            matrix_stride: 0,
        };
        let uniforms = [uniform, vertex];
        let sampler = RfVariable {
            name: b"tex".as_slice().into(),
            ty: sampler_type,
            size: 1,
            location: 0,
            vertex_offset: u64::MAX,
            fragment_offset: u64::MAX,
            array_stride: 0,
            matrix_stride: 0,
        };
        let program = self.op("createProgram", &[]);
        self.commit_program_layout(
            program,
            31,
            true,
            &RfLayout {
                attributes: &attr,
                uniforms: uniforms.as_ptr(),
                attribute_count: 1,
                uniform_count: uniforms.len(),
                vertex_bytes: 16,
                fragment_bytes: 16,
                samplers: &sampler,
                sampler_count: 1,
            },
        );
        self.op("useProgram", &[program]);
        let location = |name: &str| {
            let name: Vec<_> = name.encode_utf16().collect();
            let location = self.op(
                "getUniformLocation",
                &[program, RfValue::range(UTF16, &name)],
            );
            assert_eq!(location.tag, HANDLE);
            location
        };
        (location("tex"), location("color"), location("scale"))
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
        }, Event::Repeat {
            first: 0,
            count: 3,
            vertex: second,
            changed: true,
        }, Event::Repeat {
            first: 3,
            count: 3,
            vertex: third,
            changed: false,
        }, Event::Draw {
            first: 0,
            vertex: last,
            input: changed,
            version: newer,
            ..
        }, Event::Clear(color, _, _), Event::Barrier(FLUSH)] => {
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
    assert!(!a
        .rec
        .events
        .iter()
        .any(|e| matches!(e, Event::Repeat { .. })));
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
fn native_range_repeat_declines_to_adjacent_geometry_and_revalidates_mutations() {
    let mut h = Harness::new(1);
    let (program, loc) = h.scalar_program(7);
    h.vertices(&[0; 48]);
    assert_eq!(h.array(0, 3), OK);
    h.rec.decline_repeat = true;
    assert_eq!(h.array(3, 3), OK);
    assert!(matches!(
        h.rec.events.last(),
        Some(Event::Draw { first: 3, count: 3, geometry_adjacent: true, input, .. })
            if input.len() == 48
    ));
    h.rec.decline_repeat = false;
    h.set(loc, 0.5);
    assert_eq!(h.array(1, 5), OK);
    assert_eq!(h.array(0, 3), OK);
    assert!(matches!(
        &h.rec.events[h.rec.events.len() - 2..],
        [
            Event::Repeat {
                first: 1,
                count: 5,
                changed: true,
                ..
            },
            Event::Repeat {
                first: 0,
                count: 3,
                changed: false,
                ..
            }
        ]
    ));
    for (first, count, expected) in [
        (4, 3, INVALID_OPERATION),
        (-1, 3, INVALID_VALUE),
        (0, -1, INVALID_VALUE),
        (i32::MAX, 2, INVALID_OPERATION),
        (i32::MAX, 0, NO_ERROR),
    ] {
        assert_eq!(h.array(0, 3), OK);
        assert_eq!(h.array(first, count), OK);
        assert!(matches!(h.rec.events.last(), Some(Event::Barrier(BREAK))));
        assert_eq!(h.error(), expected);
    }
    assert_eq!(h.array(0, 3), OK);
    assert_eq!(unsafe { rf_native_draw_arrays(h.ctx, 1, 0, 2) }, OK);
    assert!(matches!(
        h.rec.events.last(),
        Some(Event::Draw { mode: 1, .. })
    ));

    h.op(
        "bufferData",
        &[
            RfValue::number(ARRAY_BUFFER),
            RfValue::number(24),
            RfValue::number(STATIC_DRAW),
        ],
    );
    assert_eq!(h.array(3, 3), OK);
    assert_eq!(h.error(), INVALID_OPERATION);
    h.op("enableVertexArrayObjects", &[]);
    let vao = h.op("createVertexArrayOES", &[]);
    assert_eq!(h.array(0, 3), OK);
    h.op("bindVertexArrayOES", &[vao]);
    assert_eq!(h.array(3, 3), OK);
    assert!(matches!(
        h.rec.events.last(),
        Some(Event::Draw {
            geometry_adjacent: false,
            ..
        })
    ));
    h.commit_program(program, 8, true);
    assert_eq!(h.array(0, 3), OK);
    assert!(matches!(
        h.rec.events.last(),
        Some(Event::Draw { artifact: 8, .. })
    ));
    assert_eq!(h.error(), NO_ERROR);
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

const TEXTURE_2D: u32 = 0x0de1;
const TEXTURE_CUBE: u32 = 0x8513;
const CUBE_POSITIVE_X: u32 = 0x8515;
const RGBA: u32 = 0x1908;
const FRAMEBUFFER: u32 = 0x8d40;
const RENDERBUFFER: u32 = 0x8d41;
const COLOR_ATTACHMENT: u32 = 0x8ce0;
const DEPTH_ATTACHMENT: u32 = 0x8d00;
const DEPTH_STENCIL_ATTACHMENT: u32 = 0x821a;
const DEPTH_STENCIL: u32 = 0x84f9;
const DEPTH16: u32 = 0x81a5;
const COMPLETE: u32 = 0x8cd5;
const U8: u32 = 0x1401;
const U16: u32 = 0x1403;
const U32: u32 = 0x1405;
const MIN_FILTER: u32 = 0x2801;
const NEAREST: u32 = 0x2600;

fn numbers<const N: usize>(values: [u32; N]) -> [RfValue; N] {
    values.map(RfValue::number)
}

fn pixels(bytes: &[u8], aux: u32) -> RfValue {
    RfValue {
        aux,
        ..RfValue::range(PIXELS, bytes)
    }
}

#[test]
fn dom_upload_mip_subupdate_and_indexed_draw_keep_exact_versions() {
    let mut h = Harness::new(9);
    let (sampler, color, _) = h.sampler_program(0x8b5e);
    h.vertices(&[0; 48]);
    let index = h.op("createBuffer", &[]);
    let index_target = RfValue::number(ELEMENT_ARRAY_BUFFER);
    h.op("bindBuffer", &[index_target, index]);
    h.op(
        "bufferData",
        &[
            index_target,
            RfValue::range(BYTES, &[0_u8, 0, 0, 0, 1, 0, 2, 0]),
            RfValue::number(DYNAMIC_DRAW),
        ],
    );
    let texture = h.op("createTexture", &[]);
    h.op("bindTexture", &[RfValue::number(TEXTURE_2D), texture]);
    h.op("pixelStorei", &numbers([0x0cf5, 8]));
    h.op("pixelStorei", &numbers([0x9240, 1]));
    h.op("pixelStorei", &numbers([0x9241, 1]));
    let [target, level, format, x, y, width, height, ty] =
        numbers([TEXTURE_2D, 0, RGBA, 0, 0, 2, 2, U8]);
    let preflight = h.op(
        "prepareDomTextureUpload",
        &[
            RfValue::boolean(false),
            target,
            level,
            format,
            x,
            y,
            width,
            height,
            format,
            ty,
            RfValue::boolean(true),
            RfValue::boolean(false),
            RfValue::boolean(false),
        ],
    );
    assert_eq!((preflight.tag, preflight.len), (I32, 3));
    h.rec.events.clear();
    let mut source = [
        88, 200, 100, 40, 128, 100, 30, 5, 0, 3, 4, 5, 255, 200, 101, 50, 64, 99,
    ];
    assert_eq!(
        unsafe {
            rf_native_tex_image_2d(
                h.ctx,
                TEXTURE_2D,
                0,
                RGBA,
                2,
                2,
                0,
                RGBA,
                U8,
                pixels(&source[1..17], PIXEL_DOM),
            )
        },
        OK,
    );
    source.fill(11);
    h.op("generateMipmap", &[target]);
    let indexed = || unsafe { rf_native_draw_elements(h.ctx, TRIANGLES, 3, U16, 2.0) };
    assert_eq!(unsafe { rf_native_uniform1i(h.ctx, sampler.handle, 0) }, OK);
    let mut values = [99., 1., 2., 3., 4., 99.];
    assert_eq!(
        unsafe { rf_native_uniform4fv(h.ctx, color.handle, values[1..].as_ptr(), 4) },
        OK
    );
    values.fill(5.);
    assert_eq!(indexed(), OK);
    let mut index_update = [99, 3, 0, 99];
    assert_eq!(
        unsafe {
            rf_native_buffer_sub_data(h.ctx, ELEMENT_ARRAY_BUFFER, 4.0, index_update[1..3].into())
        },
        OK,
    );
    index_update.fill(33);
    assert_eq!(indexed(), OK);
    let mut patch = [11, 6, 7, 8, 255, 12];
    assert_eq!(
        unsafe {
            rf_native_tex_sub_image_2d(
                h.ctx,
                TEXTURE_2D,
                0,
                1,
                0,
                1,
                1,
                RGBA,
                U8,
                pixels(&patch[1..5], 0),
            )
        },
        OK,
    );
    patch.fill(22);
    assert_eq!(indexed(), OK);
    h.op("texParameteri", &numbers([TEXTURE_2D, MIN_FILTER, 0x2700]));
    assert_eq!(indexed(), OK);
    h.op("deleteTexture", &[texture]);
    assert_eq!(indexed(), OK);
    assert_eq!(h.error(), NO_ERROR);
    let events: Vec<_> = h
        .rec
        .events
        .iter()
        .filter(|e| !matches!(e, Event::Barrier(BREAK)))
        .collect();
    let [Event::Resource {
        kind: DEFINE_TEXTURE,
        version: base,
        data,
        ..
    }, Event::Resource {
        kind: GENERATE_TEXTURE_MIP,
        version: mip,
        previous: mip_source,
        ..
    }, Event::Draw {
        index,
        index_type: U16,
        index_versions,
        offset: 2,
        samples,
        sampled_previous: false,
        fragment,
        fragment_adjacent: false,
        ..
    }, Event::Draw {
        index: next_index,
        index_versions: next_versions,
        sampled_previous: true,
        fragment_adjacent: true,
        ..
    }, Event::Resource {
        kind: UPDATE_TEXTURE,
        version: updated,
        previous: parent,
        data: update,
        extent: [1, 0, 1, 1],
        ..
    }, Event::Draw {
        samples: after_update,
        sampled_previous: false,
        fragment_adjacent: true,
        ..
    }, Event::Draw {
        samples: after_sampler,
        sampled_previous: false,
        fragment_adjacent: true,
        ..
    }, Event::Resource {
        kind: RETIRE_TEXTURE,
        version: deleted_base,
        ..
    }, Event::Resource {
        kind: RETIRE_TEXTURE,
        version: deleted_mip,
        ..
    }, Event::Draw {
        samples: incomplete,
        sampled_previous: false,
        ..
    }] = events.as_slice()
    else {
        panic!("{events:?}");
    };
    assert_eq!(
        data,
        &[3, 4, 5, 255, 50, 25, 13, 64, 100, 50, 20, 128, 0, 0, 0, 0]
    );
    assert_eq!((mip.level, *mip_source), (1, *base));
    assert_eq!(samples[0].images, [*base, *mip]);
    assert_eq!(
        fragment.as_slice(),
        [1.0_f32, 2., 3., 4.].map(f32::to_le_bytes).concat()
    );
    assert_eq!(index, &[0, 0, 0, 0, 1, 0, 2, 0]);
    assert_eq!(next_index, &[0, 0, 0, 0, 3, 0, 2, 0]);
    assert_eq!(*next_versions, (index_versions.0, index_versions.1 + 1));
    assert_eq!((parent, update.as_slice()), (base, &[6, 7, 8, 255][..]));
    assert_eq!(
        (updated.storage_generation, updated.content_version),
        (base.storage_generation, base.content_version + 1)
    );
    assert_eq!(after_update[0].images, [*updated, *mip]);
    assert_eq!(after_sampler[0].images, [*updated, *mip]);
    assert_eq!(after_sampler[0].min_filter, 0x2700);
    assert_eq!((deleted_base, deleted_mip), (updated, mip));
    assert!(incomplete[0].images.is_empty());
}

#[test]
fn npot_and_cube_completeness_are_published_without_invalid_mips() {
    let h = Harness::new(9);
    h.sampler_program(0x8b5e);
    let two_d = h.op("createTexture", &[]);
    h.op("bindTexture", &[RfValue::number(TEXTURE_2D), two_d]);
    assert_eq!(
        unsafe {
            rf_native_tex_image_2d(
                h.ctx,
                TEXTURE_2D,
                0,
                RGBA,
                3,
                2,
                0,
                RGBA,
                U8,
                RfValue::default(),
            )
        },
        OK,
    );
    h.op("generateMipmap", &numbers([TEXTURE_2D]));
    assert_eq!(h.error(), INVALID_OPERATION);
    assert_eq!(h.array(0, 3), OK);
    h.op("texParameteri", &numbers([TEXTURE_2D, MIN_FILTER, NEAREST]));
    h.op("texParameteri", &numbers([TEXTURE_2D, 0x2802, 0x812f]));
    h.op("texParameteri", &numbers([TEXTURE_2D, 0x2803, 0x812f]));
    assert_eq!(h.array(0, 3), OK);
    h.sampler_program(0x8b60);
    let cube = h.op("createTexture", &[]);
    h.op("bindTexture", &[RfValue::number(TEXTURE_CUBE), cube]);
    let define_face = |target| {
        let args = numbers([target, 0, RGBA, 2, 2, 0, RGBA, U8]);
        let mut with_pixels = [RfValue::default(); 9];
        with_pixels[..8].copy_from_slice(&args);
        h.op("texImage2D", &with_pixels);
    };
    for face in CUBE_POSITIVE_X..CUBE_POSITIVE_X + 5 {
        define_face(face);
    }
    h.op("generateMipmap", &numbers([TEXTURE_CUBE]));
    assert_eq!(h.error(), INVALID_OPERATION);
    assert_eq!(h.array(0, 3), OK);
    define_face(CUBE_POSITIVE_X + 5);
    h.op("generateMipmap", &numbers([TEXTURE_CUBE]));
    assert_eq!(h.array(0, 3), OK);
    assert_eq!(h.error(), NO_ERROR);
    let mip_events = h
        .rec
        .events
        .iter()
        .filter_map(|e| match e {
            Event::Resource {
                kind: GENERATE_TEXTURE_MIP,
                version,
                previous,
                ..
            } => Some((version, previous)),
            _ => None,
        })
        .collect::<Vec<_>>();
    assert_eq!(mip_events.len(), 6);
    for (index, (mip, source)) in mip_events.into_iter().enumerate() {
        assert_eq!(mip.image_target, CUBE_POSITIVE_X + index as u32);
        assert_eq!((mip.level, source.level), (1, 0));
        assert_eq!(mip.image_target, source.image_target);
    }
    let probes = h
        .rec
        .events
        .iter()
        .filter_map(|e| match e {
            Event::Draw { samples, .. } => Some(&samples[0]),
            _ => None,
        })
        .collect::<Vec<_>>();
    assert_eq!(
        probes
            .iter()
            .map(|s| (s.cube, s.images.len()))
            .collect::<Vec<_>>(),
        [(false, 0), (false, 1), (true, 0), (true, 12)]
    );
    assert_eq!(
        probes[3].images.iter().map(|v| v.level).collect::<Vec<_>>(),
        [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1]
    );
}

#[test]
fn wide_indices_are_gated_and_storage_replacement_keeps_order() {
    let h = Harness::new(1);
    h.scalar_program(31);
    h.vertices(&[0; 48]);
    let index = h.op("createBuffer", &[]);
    let target = RfValue::number(ELEMENT_ARRAY_BUFFER);
    h.op("bindBuffer", &[target, index]);
    let replace = |indices: [u32; 3]| {
        let bytes = indices.map(u32::to_le_bytes).concat();
        h.op(
            "bufferData",
            &[
                target,
                RfValue::range(BYTES, &bytes),
                RfValue::number(DYNAMIC_DRAW),
            ],
        );
    };
    let indexed = || unsafe { rf_native_draw_elements(h.ctx, TRIANGLES, 3, U32, 0.0) };
    replace([2, 1, 0]);
    assert_eq!(indexed(), OK);
    assert_eq!(h.error(), INVALID_ENUM);
    h.op("enableElementIndexUint", &[]);
    assert_eq!(indexed(), OK);
    replace([5, 4, 3]);
    assert_eq!(indexed(), OK);
    assert_eq!(h.error(), NO_ERROR);
    let draws = h
        .rec
        .events
        .iter()
        .filter_map(|e| match e {
            Event::Draw {
                index,
                index_type: U32,
                index_versions,
                ..
            } => Some((index, index_versions)),
            _ => None,
        })
        .collect::<Vec<_>>();
    assert_eq!(draws.len(), 2);
    assert_eq!((draws[0].0[0], draws[1].0[0]), (2, 5));
    assert_ne!(draws[0].1 .0, draws[1].1 .0);
}

#[test]
fn indexed_repeat_uses_sampled_template_and_a_fresh_vertex_row() {
    let mut h = Harness::new(1);
    let (_, color, scale) = h.sampler_program(0x8b5e);
    let idx = h.op("createBuffer", &[]);
    let index_target = RfValue::number(ELEMENT_ARRAY_BUFFER);
    h.op("bindBuffer", &[index_target, idx]);
    h.op(
        "bufferData",
        &[
            index_target,
            RfValue::range(BYTES, &[0_u8, 1, 2]),
            RfValue::number(STATIC_DRAW),
        ],
    );
    let texture = h.op("createTexture", &[]);
    h.op("bindTexture", &[RfValue::number(TEXTURE_2D), texture]);
    assert_eq!(
        unsafe {
            rf_native_tex_image_2d(
                h.ctx,
                TEXTURE_2D,
                0,
                RGBA,
                1,
                1,
                0,
                RGBA,
                U8,
                RfValue::default(),
            )
        },
        OK,
    );
    h.rec.events.clear();
    let draw = || unsafe { rf_native_draw_elements(h.ctx, TRIANGLES, 3, U8, 0.0) };
    h.set(scale, 0.25);
    assert_eq!(draw(), OK);
    h.set(scale, 0.75);
    assert_eq!(draw(), OK);
    let green = [0.0, 1.0, 0.0, 1.0];
    assert_eq!(
        unsafe { rf_native_uniform4fv(h.ctx, color.handle, green.as_ptr(), 4) },
        OK,
    );
    assert_eq!(draw(), OK);
    let [Event::Draw {
        index_type: U8,
        samples,
        fragment: old_fragment,
        ..
    }, Event::Repeat {
        vertex: v,
        changed: true,
        ..
    }, Event::Draw {
        index_type: U8,
        sampled_previous: true,
        fragment: new_fragment,
        fragment_adjacent: false,
        ..
    }] = h.rec.events.as_slice()
    else {
        panic!("{:?}", h.rec.events);
    };
    assert_eq!(samples[0].images.len(), 1);
    assert_eq!(f32::from_le_bytes(v[..4].try_into().unwrap()), 0.75);
    assert_ne!(old_fragment, new_fragment);
}

#[test]
fn a_failed_resource_callback_loses_the_context() {
    let mut h = Harness::new(1);
    let texture = h.op("createTexture", &[]);
    h.op("bindTexture", &[RfValue::number(TEXTURE_2D), texture]);
    h.rec.fail_resource = true;
    let status = unsafe {
        rf_native_tex_image_2d(
            h.ctx,
            TEXTURE_2D,
            0,
            RGBA,
            2,
            2,
            0,
            RGBA,
            U8,
            RfValue::default(),
        )
    };
    assert_eq!(status, DEVICE_FAILED);
    assert_eq!(h.error(), CONTEXT_LOST_WEBGL);
    assert_eq!(h.array(0, 3), OK);
    assert!(!h.rec.events.iter().any(|e| matches!(e, Event::Draw { .. })));
}

#[test]
fn framebuffer_copies_publish_signed_source_and_exact_destination() {
    let mut h = Harness::new(1);
    let texture = h.op("createTexture", &[]);
    h.op("bindTexture", &[RfValue::number(TEXTURE_2D), texture]);
    // The signed GLint internal format arrives with its exact 32-bit bits;
    // neither the direct entry nor the shared core accepts it as an RGBA match.
    assert_eq!(
        unsafe {
            rf_native_tex_image_2d(
                h.ctx,
                TEXTURE_2D,
                0,
                u32::MAX,
                2,
                2,
                0,
                RGBA,
                U8,
                RfValue::default(),
            )
        },
        OK,
    );
    assert_eq!(h.error(), INVALID_OPERATION);
    h.rec.events.clear();
    h.op("clear", &numbers([0x4000]));
    let mut full = numbers([TEXTURE_2D, 0, RGBA, 0, 10, 2, 2, 0]);
    full[3] = RfValue::number(-1);
    h.op("copyTexImage2D", &full);
    h.op(
        "copyTexSubImage2D",
        &numbers([TEXTURE_2D, 0, 1, 1, 5, 4, 1, 1]),
    );
    assert_eq!(h.error(), NO_ERROR);
    let events: Vec<_> = h
        .rec
        .events
        .iter()
        .filter(|e| !matches!(e, Event::Barrier(BREAK)))
        .collect();
    let [Event::Clear(_, _, _), Event::Resource {
        kind: COPY_TEXTURE,
        version: defined,
        previous: empty,
        source_origin: [-1, 10],
        extent: [0, 0, 2, 2],
        ..
    }, Event::Resource {
        kind: COPY_TEXTURE,
        version: updated,
        previous,
        source_origin: [5, 4],
        extent: [1, 1, 1, 1],
        ..
    }] = events.as_slice()
    else {
        panic!("{events:?}");
    };
    assert_eq!(*empty, RfTextureVersion::default());
    assert_eq!(defined, previous);
    assert_eq!(defined.storage_generation, updated.storage_generation);
    assert_eq!(defined.content_version + 1, updated.content_version);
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
    assert!(matches!(
        h.rec.events.as_slice(),
        [
            Event::Barrier(BREAK),
            Event::Read([2, 3, 2, 2], RfTarget { is_default: 1, .. })
        ]
    ));
}

impl Harness {
    fn define(&self, image: u32, level: i32, width: i32, height: i32) {
        assert_eq!(
            unsafe {
                rf_native_tex_image_2d(
                    self.ctx,
                    image,
                    level,
                    RGBA,
                    width,
                    height,
                    0,
                    RGBA,
                    U8,
                    RfValue::default(),
                )
            },
            OK
        );
    }

    fn bind_framebuffer(&self, fbo: RfValue) {
        self.op("bindFramebuffer", &[RfValue::number(FRAMEBUFFER), fbo]);
    }

    fn attach_texture(&self, texture: RfValue, face: u32, level: u32) {
        self.op(
            "framebufferTexture2D",
            &[
                RfValue::number(FRAMEBUFFER),
                RfValue::number(COLOR_ATTACHMENT),
                RfValue::number(face),
                texture,
                RfValue::number(level),
            ],
        );
    }

    fn attach_renderbuffer(&self, point: u32, rb: RfValue) {
        let mut args = numbers([FRAMEBUFFER, point, RENDERBUFFER, 0]);
        args[3] = rb;
        self.op("framebufferRenderbuffer", &args);
    }

    fn offscreen(&self, width: i32, height: i32) -> (RfValue, RfValue) {
        let tex = self.op("createTexture", &[]);
        self.op("bindTexture", &[RfValue::number(TEXTURE_2D), tex]);
        self.define(TEXTURE_2D, 0, width, height);
        let fbo = self.op("createFramebuffer", &[]);
        self.bind_framebuffer(fbo);
        self.attach_texture(tex, TEXTURE_2D, 0);
        (fbo, tex)
    }

    fn target(&self) -> RfTarget {
        let ctx = unsafe { &mut *self.ctx };
        let Reply::Target(t) = ctx.core.render_invoke("captureTarget", &[]) else {
            panic!("expected a complete framebuffer");
        };
        ctx.target(t)
    }
}

#[test]
fn cube_mip_writes_sample_copy_replace_and_retire_in_order() {
    let h = Harness::new(1);
    h.scalar_program(21);
    h.vertices(&[0; 24]);
    let cube = h.op("createTexture", &[]);
    h.op("bindTexture", &[RfValue::number(TEXTURE_CUBE), cube]);
    for face in CUBE_POSITIVE_X..CUBE_POSITIVE_X + 6 {
        h.define(face, 0, 4, 4);
    }
    let face = CUBE_POSITIVE_X + 3;
    h.op("enableFramebufferMipmaps", &[]);
    h.define(face, 1, 2, 2);
    let fbo = h.op("createFramebuffer", &[]);
    h.bind_framebuffer(fbo);
    h.attach_texture(cube, face, 1);
    assert_eq!(
        h.op("checkFramebufferStatus", &numbers([FRAMEBUFFER]))
            .number,
        COMPLETE.into()
    );
    assert_eq!(
        h.op(
            "getFramebufferAttachmentParameter",
            &numbers([FRAMEBUFFER, COLOR_ATTACHMENT, 0x8cd3])
        )
        .number,
        face.into()
    );
    h.op("clearStencil", &[RfValue::number(-2)]);
    h.op("clear", &numbers([0x4400]));
    assert_eq!(h.array(0, 3), OK);
    assert_eq!(h.array(0, 3), OK);

    let copy = h.op("createTexture", &[]);
    h.op("bindTexture", &[RfValue::number(TEXTURE_2D), copy]);
    h.op("texParameteri", &numbers([TEXTURE_2D, MIN_FILTER, NEAREST]));
    h.op(
        "copyTexImage2D",
        &numbers([TEXTURE_2D, 0, RGBA, 0, 0, 2, 2, 0]),
    );
    h.bind_framebuffer(RfValue::default());
    h.sampler_program(0x8b5e);
    assert_eq!(h.array(0, 3), OK);
    h.define(face, 1, 2, 2);
    h.op("deleteFramebuffer", &[fbo]);
    h.op("deleteTexture", &[cube]);
    assert_eq!(h.error(), NO_ERROR);

    let events: Vec<_> = h
        .rec
        .events
        .iter()
        .filter(|e| !matches!(e, Event::Barrier(BREAK)))
        .collect();
    let [Event::Resource {
        kind: DEFINE_TEXTURE,
        version: initial,
        ..
    }, Event::Clear(_, clear, 254), Event::Resource {
        kind: WRITE_TEXTURE,
        previous: old_clear,
        version: after_clear,
        ..
    }, Event::Draw { target: draw0, .. }, Event::Resource {
        kind: WRITE_TEXTURE,
        previous: old0,
        version: after0,
        ..
    }, Event::Draw { target: draw1, .. }, Event::Resource {
        kind: WRITE_TEXTURE,
        previous: old1,
        version: after1,
        ..
    }, Event::Resource {
        kind: COPY_TEXTURE,
        source,
        version: copied,
        ..
    }, Event::Draw {
        samples,
        target: default,
        ..
    }, Event::Resource {
        kind: DEFINE_TEXTURE,
        version: replacement,
        ..
    }, retired @ ..] = &events[6..]
    else {
        panic!("{events:#?}");
    };
    assert_eq!(initial.image_target, face);
    assert_eq!(initial.level, 1);
    assert_eq!(&clear.color, initial);
    assert_eq!(old_clear, initial);
    assert_eq!(&draw0.color, after_clear);
    assert_eq!(old0, after_clear);
    assert_eq!(&draw1.color, after0);
    assert_eq!(old1, after0);
    assert_eq!(&source.color, after1);
    assert_eq!(after1.storage_generation, initial.storage_generation);
    assert_eq!(after1.content_version, initial.content_version + 3);
    assert_eq!(default.is_default, 1);
    assert_eq!(samples[0].images, [*copied]);
    assert_eq!(
        replacement.storage_generation,
        after1.storage_generation + 1
    );
    assert_eq!(retired.len(), 7);
    assert!(retired.iter().all(|event| matches!(
        event,
        Event::Resource {
            kind: RETIRE_TEXTURE,
            ..
        }
    )));
    assert!(retired
        .iter()
        .any(|event| matches!(event, Event::Resource { version, .. } if version == replacement)));
}

#[test]
fn deleted_attachments_survive_until_their_last_framebuffer_is_deleted() {
    let mut h = Harness::new(1);
    let (fbo, tex) = h.offscreen(3, 2);
    let rb = h.op("createRenderbuffer", &[]);
    assert_eq!(h.op("isRenderbuffer", &[rb]).number, 0.0);
    h.op("bindRenderbuffer", &[RfValue::number(RENDERBUFFER), rb]);
    h.op(
        "renderbufferStorage",
        &numbers([RENDERBUFFER, DEPTH_STENCIL, 3, 2]),
    );
    assert_eq!(
        h.op("getRenderbufferParameter", &numbers([RENDERBUFFER, 0x8d55]))
            .number,
        8.0
    );
    h.attach_renderbuffer(DEPTH_STENCIL_ATTACHMENT, rb);
    assert_eq!(h.op("isFramebuffer", &[fbo]).number, 1.0);
    assert_eq!(h.op("isRenderbuffer", &[rb]).number, 1.0);
    h.bind_framebuffer(RfValue::default());
    h.rec.events.clear();
    h.op("deleteTexture", &[tex]);
    h.op("deleteRenderbuffer", &[rb]);
    assert_eq!(h.op("isTexture", &[tex]).number, 0.0);
    assert_eq!(h.op("isRenderbuffer", &[rb]).number, 0.0);
    h.bind_framebuffer(fbo);
    assert_eq!(
        h.op("checkFramebufferStatus", &numbers([FRAMEBUFFER]))
            .number,
        COMPLETE.into()
    );
    assert_eq!(
        h.op(
            "getFramebufferAttachmentParameter",
            &numbers([FRAMEBUFFER, COLOR_ATTACHMENT, 0x8cd1])
        )
        .handle,
        tex.handle
    );
    h.op("clear", &numbers([0x4500]));
    h.op("deleteFramebuffer", &[fbo]);
    assert_eq!(h.op("isFramebuffer", &[fbo]).number, 0.0);
    assert_eq!(h.target().is_default, 1);
    assert_eq!(h.error(), NO_ERROR);
    let events: Vec<_> = h
        .rec
        .events
        .iter()
        .filter(|e| !matches!(e, Event::Barrier(BREAK)))
        .collect();
    assert!(matches!(
        events.as_slice(),
        [Event::Clear(_, RfTarget { has_depth: 1, has_stencil: 1, .. }, 0),
         Event::Resource { kind: WRITE_TEXTURE, version: written, .. },
         Event::Resource { kind: RETIRE_TEXTURE, version: retired_tex, .. },
         Event::Resource { kind: RETIRE_RENDERBUFFER, version: retired_rb, .. }]
        if written == retired_tex && retired_tex.texture == tex.handle && retired_rb.texture == rb.handle
    ));
}

#[test]
fn offscreen_read_plan_clips_signed_rectangles_and_preserves_pack_stride() {
    let h = Harness::new(1);
    let (_, tex) = h.offscreen(3, 2);
    h.op("pixelStorei", &numbers([0x0d05, 8]));
    let read_plan = |rect: [i32; 4], len| {
        unsafe extern "C" fn list(user: *mut c_void, v: *const RfValue) {
            let v = unsafe { &*v };
            if v.tag == READ_PLAN {
                unsafe { &mut *user.cast::<Vec<f64>>() }.extend(
                    unsafe { view::<RfValue>(v.data.cast(), v.len) }
                        .unwrap()
                        .iter()
                        .map(|v| v.number),
                );
            }
        }
        let name = "Uint8Array".encode_utf16().collect::<Vec<_>>();
        let mut args = rect.map(RfValue::number).to_vec();
        args.extend([
            RfValue::number(RGBA),
            RfValue::number(U8),
            RfValue::range(UTF16, &name),
            RfValue::number(len),
        ]);
        let mut plan = Vec::<f64>::new();
        let status = unsafe {
            rf_native_invoke(
                h.ctx,
                b"prepareReadPixels".as_slice().into(),
                args.as_ptr(),
                args.len(),
                Some(list),
                (&mut plan as *mut Vec<f64>).cast(),
            )
        };
        assert_eq!(status, OK);
        plan
    };
    assert!(read_plan([-1, -1, 3, 4], 59).is_empty());
    assert_eq!(h.error(), INVALID_OPERATION);
    assert_eq!(
        read_plan([-1, -1, 3, 4], 60),
        [0., 0., 2., 2., 20., 16., 60., 3., 2., 0.]
    );
    assert_eq!(
        read_plan([2, 1, 3, 2], 28),
        [2., 1., 1., 1., 0., 16., 28., 3., 2., 0.]
    );
    assert_eq!(
        read_plan([9, 2, 3, 2], 28),
        [0., 0., 0., 0., 0., 16., 28., 3., 2., 0.]
    );
    let mut packed = [231; 20];
    assert_eq!(
        unsafe { rf_native_read(h.ctx, 0, 0, 2, 2, packed.as_mut_ptr(), packed.len()) },
        OK
    );
    assert_eq!(
        packed,
        [0, 0, 0, 255, 0, 0, 0, 255, 0, 1, 0, 255, 0, 1, 0, 255, 231, 231, 231, 231]
    );
    assert!(
        matches!(h.rec.events.last(), Some(Event::Read([0, 0, 2, 2], target)) if target.color.texture == tex.handle)
    );
    assert_eq!(h.error(), NO_ERROR);
}

#[test]
fn rejected_clear_and_draw_do_not_advance_storage_but_failed_publication_loses_context() {
    let mut h = Harness::new(1);
    h.scalar_program(1);
    let (_, _) = h.offscreen(2, 2);
    let initial = h.target().color;
    h.rec.events.clear();
    h.rec.reject_clear = true;
    h.op("clear", &numbers([0x4000]));
    assert_eq!(h.error(), OUT_OF_MEMORY);
    assert_eq!(h.target().color, initial);
    h.rec.reject_clear = false;
    h.rec.reject_draw = true;
    assert_eq!(h.array(0, 3), OK);
    assert_eq!(h.error(), OUT_OF_MEMORY);
    assert_eq!(h.target().color, initial);
    assert!(h
        .rec
        .events
        .iter()
        .all(|e| matches!(e, Event::Barrier(BREAK))));

    // The host accepts this draw but declines the after record. Continuing
    // would expose pixels and a version that disagree, so mark the context lost.
    h.rec.events.clear();
    h.rec.reject_draw = false;
    h.rec.fail_resource = true;
    assert_eq!(h.array(0, 3), DEVICE_FAILED);
    assert_eq!(h.error(), CONTEXT_LOST_WEBGL);
    assert_eq!(h.error(), NO_ERROR);
    assert!(matches!(&h.rec.events[..2], [
        Event::Draw { target, .. },
        Event::Resource { kind: WRITE_TEXTURE, previous, version, .. }
    ] if target.color == initial && *previous == initial && version.content_version == initial.content_version + 1));
}

#[test]
fn rejected_finish_fence_and_readback_loss_are_observable_once() {
    let mut h = Harness::new(1);
    let (_, _) = h.offscreen(2, 2);
    let rb = h.op("createRenderbuffer", &[]);
    h.op("bindRenderbuffer", &[RfValue::number(RENDERBUFFER), rb]);
    h.op(
        "renderbufferStorage",
        &numbers([RENDERBUFFER, DEPTH16, 2, 2]),
    );
    h.attach_renderbuffer(DEPTH_ATTACHMENT, rb);
    assert_eq!((h.target().has_depth, h.target().has_stencil), (1, 0));
    h.op("clear", &numbers([0x4100]));
    h.op("flush", &[]);
    h.rec.fail_fence = true;
    assert_eq!(h.render("finish", &[]).0, DEVICE_FAILED);
    assert_eq!(h.error(), CONTEXT_LOST_WEBGL);
    assert_eq!(h.error(), NO_ERROR);

    let mut h = Harness::new(2);
    h.rec.fail_read = true;
    let mut data = [99; 4];
    assert_eq!(
        unsafe { rf_native_read(h.ctx, 0, 0, 1, 1, data.as_mut_ptr(), data.len()) },
        DEVICE_FAILED
    );
    assert_eq!(data, [99; 4]);
    assert_eq!(h.error(), CONTEXT_LOST_WEBGL);
    assert_eq!(h.error(), NO_ERROR);
}

#[test]
fn version_layout_negotiation_is_portable() {
    assert_eq!(rf_native_abi_version(), 8);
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

#[test]
fn vao_element_lifetime_and_index_extension_gate_reach_the_executor() {
    let h = Harness::new(1);
    h.scalar_program(42);
    let n = RfValue::number;
    let null = RfValue::default();
    assert_eq!(h.op("supportsVertexArrayObjects", &[]).number, 1.0);
    h.op("enableVertexArrayObjects", &[]);
    let a = h.op("createVertexArrayOES", &[]);
    let b = h.op("createVertexArrayOES", &[]);
    assert_eq!(a.handle.kind, 8);
    let elements = h.op("createBuffer", &[]);
    for vao in [a, b] {
        assert_eq!(h.op("bindVertexArrayOES", &[vao]).number, 1.0);
        h.vertices(&[0; 32]);
        h.op("bindBuffer", &[n(ELEMENT_ARRAY_BUFFER), elements]);
    }
    let indices = [0u32, 1, 2, 3].map(u32::to_ne_bytes).concat();
    h.op(
        "bufferData",
        &[
            n(ELEMENT_ARRAY_BUFFER),
            RfValue::range(BYTES, &indices),
            n(STATIC_DRAW),
        ],
    );
    let draw = |ty| unsafe { rf_native_draw_elements(h.ctx, TRIANGLES, 3, ty, 0.0) };
    assert_eq!(draw(0x1405), OK);
    assert_eq!(h.error(), INVALID_ENUM);
    h.op("enableElementIndexUint", &[]);
    assert_eq!(draw(0x1405), OK);
    assert_eq!(h.error(), 0);
    h.op("deleteBuffer", &[elements]);
    assert_eq!(
        h.op("getBufferBinding", &[n(ELEMENT_ARRAY_BUFFER_BINDING)])
            .tag,
        NULL
    );
    h.op("bindVertexArrayOES", &[a]);
    assert_eq!(
        h.op("getBufferBinding", &[n(ELEMENT_ARRAY_BUFFER_BINDING)])
            .handle,
        elements.handle
    );
    assert_eq!(draw(0x1405), OK);
    assert_eq!(draw(0x1403), OK);
    assert_eq!(h.error(), 0);
    let types = h
        .rec
        .events
        .iter()
        .filter_map(|event| match event {
            Event::Draw {
                index_type, index, ..
            } => {
                assert_eq!(index, &indices);
                Some(*index_type)
            }
            _ => None,
        })
        .collect::<Vec<_>>();
    assert_eq!(types, [0x1405, 0x1405, 0x1403]);
    h.op("deleteVertexArrayOES", &[a]);
    assert_eq!(h.op("getParameter", &[n(0x85b5)]).tag, NULL);
    assert_eq!(h.op("isVertexArrayOES", &[a]).number, 0.0);
    assert_eq!(h.op("isVertexArrayOES", &[b]).number, 1.0);
    h.op("bindVertexArrayOES", &[a]);
    assert_eq!(h.error(), INVALID_OPERATION);
    h.op("bindVertexArrayOES", &[null]);
}

#[test]
fn all_gl_topologies_preserve_matrix_columns_and_generic_values() {
    let h = Harness::new(1);
    let n = RfValue::number;
    let program = h.op("createProgram", &[]);
    let matrix = RfVariable {
        name: b"basis".as_slice().into(),
        ty: 0x8b5b, // FLOAT_MAT3
        size: 1,
        location: 0,
        ..Default::default()
    };
    h.commit_program_layout(
        program,
        42,
        true,
        &RfLayout {
            attributes: &matrix,
            attribute_count: 1,
            uniforms: std::ptr::null(),
            uniform_count: 0,
            vertex_bytes: 0,
            fragment_bytes: 0,
            samplers: std::ptr::null(),
            sampler_count: 0,
        },
    );
    h.op("useProgram", &[program]);
    h.vertices(&[0; 32]);
    h.op("vertexAttrib3f", &[n(1), n(1), n(2), n(3)]);
    h.op(
        "vertexAttrib4fv",
        &[n(2), RfValue::range(F32, &[4.0f32, 5.0, 6.0, 7.0])],
    );
    for mode in 0..=6 {
        assert_eq!(unsafe { rf_native_draw_arrays(h.ctx, mode, 1, 3) }, OK);
    }
    let mut modes = Vec::new();
    for event in &h.rec.events {
        if let Event::Draw {
            mode,
            first,
            count,
            attributes,
            ..
        } = event
        {
            modes.push(*mode);
            assert_eq!((*first, *count), (1, 3));
            assert_eq!(
                attributes,
                &[
                    (0, FLOAT_VEC3, true, [0.0, 0.0, 0.0, 1.0]),
                    (1, FLOAT_VEC3, false, [1.0, 2.0, 3.0, 1.0]),
                    (2, FLOAT_VEC3, false, [4.0, 5.0, 6.0, 7.0]),
                ]
            );
        }
    }
    assert_eq!(modes, [0, 1, 2, 3, 4, 5, 6]);
    assert_eq!(h.error(), 0);
}

#[test]
fn matrix_spans_are_snapshotted_with_column_padding_and_transpose_validation() {
    let h = Harness::new(1);
    let program = h.op("createProgram", &[]);
    let fields = [
        RfVariable {
            name: b"m".as_slice().into(),
            ty: 0x8b5b,
            size: 1,
            vertex_offset: 0,
            fragment_offset: u64::MAX,
            matrix_stride: 16,
            ..Default::default()
        },
        RfVariable {
            name: b"n".as_slice().into(),
            ty: 0x8b5c,
            size: 1,
            vertex_offset: 48,
            fragment_offset: u64::MAX,
            matrix_stride: 16,
            ..Default::default()
        },
    ];
    h.commit_program_layout(
        program,
        42,
        true,
        &RfLayout {
            attributes: std::ptr::null(),
            attribute_count: 0,
            uniforms: fields.as_ptr(),
            uniform_count: 2,
            vertex_bytes: 112,
            fragment_bytes: 0,
            samplers: std::ptr::null(),
            sampler_count: 0,
        },
    );
    h.op("useProgram", &[program]);
    let location = |name: u8| {
        h.op(
            "getUniformLocation",
            &[program, RfValue::range(UTF16, &[u16::from(name)])],
        )
        .handle
    };
    let mut mat3 = std::array::from_fn::<_, 9, _>(|i| (i + 1) as f32);
    let mut mat4 = std::array::from_fn::<_, 20, _>(|i| i as f32 - 1.0);
    unsafe {
        assert_eq!(
            rf_native_uniform_matrix3fv(h.ctx, location(b'm'), 0, mat3.as_ptr(), 9),
            OK
        );
        assert_eq!(
            rf_native_uniform_matrix4fv(h.ctx, location(b'n'), 0, mat4[2..18].as_ptr(), 16),
            OK
        );
        assert_eq!(
            rf_native_uniform_matrix4fv(h.ctx, location(b'n'), 1, mat4[0..16].as_ptr(), 16),
            OK
        );
    }
    assert_eq!(h.error(), INVALID_VALUE);
    assert_eq!(mat3[0], 1.0);
    assert_eq!(mat4[2], 1.0);
    mat3.fill(-1.0);
    mat4.fill(-1.0);
    assert_eq!(h.array(0, 3), OK);
    let vertex = h
        .rec
        .events
        .iter()
        .find_map(|event| match event {
            Event::Draw { vertex, .. } => Some(vertex),
            _ => None,
        })
        .unwrap();
    let words = vertex
        .chunks_exact(4)
        .map(|bytes| f32::from_ne_bytes(bytes.try_into().unwrap()))
        .collect::<Vec<_>>();
    assert_eq!(
        &words[..12],
        &[1., 2., 3., 0., 4., 5., 6., 0., 7., 8., 9., 0.]
    );
    assert_eq!(
        &words[12..],
        &(1..=16).map(|i| i as f32).collect::<Vec<_>>()
    );
}

#[test]
fn native_extension_and_query_dispatch_uses_core_state() {
    let h = Harness::new(1);
    let n = RfValue::number;
    for name in [
        "supportsShaderExtensions",
        "supportsElementIndexUint",
        "supportsBlendMinmax",
        "supportsSrgbTextures",
        "supportsFloatTextures",
    ] {
        assert_eq!(h.op(name, &[]).number, 1.0, "{name}");
    }
    assert_eq!(h.op("supportsFloatLinearTextures", &[]).number, 0.0);
    assert_eq!(h.render("enableFloatLinearTextures", &[]).0, UNSUPPORTED);
    assert_eq!(h.op("getParameter", &[n(0x8b8b)]).tag, NULL);
    assert_eq!(h.error(), INVALID_ENUM);
    h.op("enableShaderExtension", &[n(7)]);
    assert_eq!(h.op("getParameter", &[n(0x8b8b)]).number, 0x1100 as f64);
    h.op("enableBlendMinmax", &[]);
    h.op("blendEquation", &[n(0x8008)]);
    assert_eq!(h.op("getParameter", &[n(0x8009)]).number, 0x8008 as f64);
    h.op("viewport", &[n(1), n(2), n(4), n(5)]);
    h.op("scissor", &[n(3), n(4), n(5), n(6)]);
    for pname in [0x0ba2, 0x0c10] {
        let reply = h.op("getParameter", &[n(pname)]);
        assert_eq!((reply.tag, reply.len), (I32, 4));
    }
    let precision = h.op("getShaderPrecisionFormat", &[n(VERTEX_SHADER), n(0x8df2)]);
    assert_eq!(precision.tag, PRECISION);
    let shader = h.op("createShader", &[n(VERTEX_SHADER)]);
    assert_eq!(h.op("getShaderInfoLog", &[shader]).len, 0);
    let (program, _) = h.scalar_program(42);
    assert_eq!(
        h.op("getProgramInfoLog", &[program]).len,
        "recorded link".len()
    );
    assert_eq!(h.error(), 0);
}

#[test]
fn depth_clamp_and_signed_bias_are_ordered_snapshots_with_device_gates() {
    let h = Harness::with_capabilities(1, true, true);
    let n = RfValue::number;
    for name in [
        "supportsCoreExtensions",
        "supportsDepthClamp",
        "supportsPolygonOffsetClamp",
        "supportsDebugShaders",
        "supportsFloatLinearTextures",
        "supportsVertexArrayObjects",
    ] {
        assert_eq!(h.op(name, &[]).number, 1.0, "{name}");
    }
    h.op("enable", &[n(0x864f)]);
    assert_eq!(h.error(), INVALID_ENUM);
    h.op("getParameter", &[n(0x8e1b)]);
    assert_eq!(h.error(), INVALID_ENUM);
    h.op("enableDepthClamp", &[]);
    h.op("enablePolygonOffsetClamp", &[]);
    h.op("enableFloatTextures", &[]);
    h.op("enableFloatLinearTextures", &[]);
    h.op("enable", &[n(0x864f)]);
    h.op(
        "polygonOffsetClampEXT",
        &[n(2), n(-1), RfValue::number(-0.25)],
    );
    h.op(
        "depthRange",
        &[RfValue::number(0.25), RfValue::number(0.75)],
    );
    h.op("sampleCoverage", &[n(4), RfValue::boolean(true)]);
    assert_eq!(h.op("getParameter", &[n(0x80aa)]).number, 1.0);
    assert_eq!(h.op("getParameter", &[n(0x80ab)]).number, 1.0);
    h.op("stencilFuncSeparate", &[n(0x0405), n(0x0202), n(6), n(31)]);
    h.op("stencilMaskSeparate", &[n(0x0405), n(15)]);
    h.op(
        "stencilOpSeparate",
        &[n(0x0405), n(0x1e01), n(0x1e03), n(0x1e00)],
    );
    assert_eq!(h.op("getParameter", &[n(0x8ca5)]).number, 15.0);
    h.op(
        "blendColor",
        &[RfValue::number(0.75), RfValue::number(0.25), n(-1), n(2)],
    );
    h.op("blendEquationSeparate", &[n(0x800a), n(0x8006)]);
    h.op("blendFuncSeparate", &[n(0x8001), n(1), n(0), n(0x0303)]);
    h.scalar_program(42);
    assert_eq!(h.array(0, 3), OK);
    h.op("disable", &[n(0x864f)]);
    h.op("polygonOffset", &[n(0), n(0)]);
    assert_eq!(h.array(0, 3), OK);
    assert_eq!(h.error(), 0);
    let draws: Vec<_> = h
        .rec
        .events
        .iter()
        .filter_map(|event| match event {
            Event::Draw { raster, .. } => Some(raster),
            _ => None,
        })
        .collect();
    let [first, second] = draws.as_slice() else {
        panic!("expected two draws");
    };
    assert_ne!(first.flags & 128, 0);
    assert_eq!(first.polygon_offset_clamp, -0.25);
    assert_eq!(first.depth_range, [0.25, 0.75]);
    assert_eq!(first.blend_color, [0.75, 0.25, 0.0, 1.0]);
    assert_eq!(first.blend_equation_rgb, 0x800a);
    assert_eq!(first.blend_dst_alpha, 0x0303);
    assert_eq!(first.stencil_back.compare_mask, 31);
    assert_eq!(first.stencil_front.reference, 0);
    assert_eq!(second.flags & 128, 0);
    assert_eq!(second.polygon_offset_clamp, 0.0);

    let other = Harness::new(2);
    assert_eq!(other.op("supportsDepthClamp", &[]).number, 0.0);
    assert_eq!(other.render("enableDepthClamp", &[]).0, UNSUPPORTED);
    assert_eq!(other.op("getParameter", &[n(0x864f)]).tag, NULL);
    assert_eq!(other.error(), INVALID_ENUM);
}

#[test]
fn compressed_upload_validation_foreign_handles_and_loss_do_not_publish() {
    let h = Harness::new(1);
    let other = Harness::new(2);
    let n = RfValue::number;
    let texture = other.op("createTexture", &[]);
    h.op("bindTexture", &[n(0), texture]);
    assert_eq!(h.error(), INVALID_OPERATION);
    h.op("bindTexture", &[n(0), RfValue::default()]);
    assert_eq!(h.error(), INVALID_ENUM);
    h.op("bindTexture", &[n(TEXTURE_2D), texture]);
    assert_eq!(h.error(), INVALID_OPERATION);
    assert_eq!(h.op("isTexture", &[texture]).number, 0.0);
    let owned = h.op("createTexture", &[]);
    h.op("bindTexture", &[n(TEXTURE_2D), owned]);
    h.op(
        "compressedTexImage2D",
        &[n(TEXTURE_2D), n(0), n(0x83f0), n(4), n(4), n(0), n(8)],
    );
    assert_eq!(h.error(), INVALID_ENUM);
    h.op(
        "compressedTexSubImage2D",
        &[n(TEXTURE_2D), n(0), n(0), n(0), n(4), n(4), n(0x83f0), n(8)],
    );
    assert_eq!(h.error(), INVALID_ENUM);
    let shader = h.op("createShader", &[n(VERTEX_SHADER)]);
    assert_eq!(h.op("getTranslatedShaderArtifact", &[shader]).tag, NULL);
    assert_eq!(other.op("getTranslatedShaderArtifact", &[shader]).tag, NULL);
    assert_eq!(other.error(), INVALID_OPERATION);
    assert_eq!(h.op("markLost", &[]).number, 1.0);
    assert_eq!(h.error(), CONTEXT_LOST_WEBGL);
    assert_eq!(h.error(), 0);
    assert_eq!(h.op("createShader", &[n(VERTEX_SHADER)]).tag, NULL);
    assert_eq!(h.op("isTexture", &[owned]).number, 0.0);
    assert!(!h
        .rec
        .events
        .iter()
        .any(|event| matches!(event, Event::Resource { .. })));
    assert_eq!(other.op("isContextLost", &[]).number, 0.0);
    let restored = Harness::new(3);
    assert_eq!(restored.op("isTexture", &[owned]).number, 0.0);
    assert_eq!(restored.op("getParameter", &[n(0x8e1b)]).tag, NULL);
    assert_eq!(restored.error(), INVALID_ENUM);
}

fn fifo_record(wire: &mut Vec<u8>, op: u32, words: impl IntoIterator<Item = u32>) {
    let start = wire.len();
    wire.extend_from_slice(&op.to_le_bytes());
    for word in words {
        wire.extend_from_slice(&word.to_le_bytes());
    }
    if !(wire.len() - start).is_multiple_of(8) {
        wire.extend_from_slice(&[0; 4]);
    }
}

fn fifo_handle(h: RfHandle) -> [u32; 3] {
    [h.context_id, h.slot, h.generation]
}

fn fifo_double(n: f64) -> [u32; 2] {
    let bits = n.to_bits();
    [bits as u32, (bits >> 32) as u32]
}

#[test]
fn native_batch_compact_uniform1f_preserves_value_and_rejects_foreign_owner() {
    let local = Harness::new(19);
    let peer = Harness::new(20);
    let (program, location) = local.scalar_program(1);
    let (_, foreign) = peer.scalar_program(1);
    assert_eq!(location.handle.slot, foreign.handle.slot);
    assert_eq!(location.handle.generation, foreign.handle.generation);

    let mut wire = Vec::new();
    fifo_record(
        &mut wire,
        40,
        [
            location.handle.slot,
            location.handle.generation,
            (-0.0f32).to_bits(),
        ],
    );
    assert_eq!(wire.len(), 16);
    fifo_record(
        &mut wire,
        1,
        fifo_handle(foreign.handle)
            .into_iter()
            .chain(fifo_double(1.)),
    );
    fifo_record(&mut wire, 40, [0, 0, f32::NAN.to_bits()]);
    assert_eq!(local.drain(&mut wire), OK);
    assert_eq!(local.error(), INVALID_OPERATION);
    assert_eq!(local.error(), NO_ERROR);
    assert_eq!(
        local
            .op("getUniform", &[program, location])
            .number
            .to_bits(),
        (-0.0f64).to_bits()
    );
}

impl Harness {
    fn drain(&self, wire: &mut [u8]) -> u32 {
        unsafe { rf_native_drain_batch(self.ctx, wire.as_mut_ptr(), wire.len()) }
    }
}

#[test]
fn native_batch_matches_direct_uniform_state_clear_and_draw_paths() {
    fn exercise(batched: bool) -> (Vec<Event>, f64) {
        let mut h = Harness::new(7);
        let program = h.op("createProgram", &[]);
        let fields = [
            (b's', FLOAT, 0, 0),
            (b'i', 0x1404, u64::MAX, 0),
            (b'v', 0x8b51, 16, 0),
            (b'w', 0x8b52, 32, 0),
            (b'm', 0x8b5b, 48, 16),
            (b'n', 0x8b5c, 96, 16),
        ]
        .map(|(name, ty, vertex_offset, matrix_stride)| RfVariable {
            name: match name {
                b's' => b"s",
                b'i' => b"i",
                b'v' => b"v",
                b'w' => b"w",
                b'm' => b"m",
                _ => b"n",
            }
            .as_slice()
            .into(),
            ty,
            size: 1,
            vertex_offset,
            fragment_offset: u64::MAX,
            matrix_stride,
            ..Default::default()
        });
        h.commit_program_layout(
            program,
            42,
            true,
            &RfLayout {
                attributes: std::ptr::null(),
                attribute_count: 0,
                uniforms: fields.as_ptr(),
                uniform_count: fields.len(),
                vertex_bytes: 160,
                fragment_bytes: 0,
                samplers: std::ptr::null(),
                sampler_count: 0,
            },
        );
        let [s, i, v, w, m, n] = [b's', b'i', b'v', b'w', b'm', b'n'].map(|name| {
            h.op(
                "getUniformLocation",
                &[program, RfValue::range(UTF16, &[u16::from(name)])],
            )
        });
        let target = 0x8893;
        let index = h.op("createBuffer", &[]);
        h.op("enableVertexArrayObjects", &[]);
        let vao = h.op("createVertexArrayOES", &[]);
        h.op("bindVertexArrayOES", &[vao]);
        h.op("bindBuffer", &[RfValue::number(target), index]);
        h.op(
            "bufferData",
            &[
                RfValue::number(target),
                RfValue::range(BYTES, &[0u8, 1, 2]),
                RfValue::number(0x88e4),
            ],
        );
        h.op("bindVertexArrayOES", &[RfValue::default()]);
        h.rec.events.clear();
        let mut vector = [1., 2., 3.];
        let vec4 = [4., 5., 6., 7.];
        let mat3 = std::array::from_fn::<_, 9, _>(|i| (i + 1) as f32);
        let mut mat4 = std::array::from_fn::<_, 16, _>(|i| (i + 1) as f32);
        if batched {
            let mut wire = Vec::new();
            fifo_record(&mut wire, 13, fifo_handle(program.handle));
            let vao_ack = wire.len() + 16;
            fifo_record(
                &mut wire,
                12,
                fifo_handle(vao.handle).into_iter().chain([0]),
            );
            fifo_record(
                &mut wire,
                10,
                fifo_handle(index.handle).into_iter().chain([target]),
            );
            fifo_record(&mut wire, 23, [0, 0, 16, 12]);
            fifo_record(&mut wire, 15, [0x0b71]);
            fifo_record(&mut wire, 17, [0]);
            fifo_record(&mut wire, 18, [0b1101]);
            fifo_record(&mut wire, 25, [0x4000]);
            fifo_record(
                &mut wire,
                1,
                fifo_handle(s.handle).into_iter().chain(fifo_double(0.25)),
            );
            fifo_record(
                &mut wire,
                2,
                fifo_handle(i.handle).into_iter().chain([(-13i32) as u32]),
            );
            fifo_record(
                &mut wire,
                3,
                fifo_handle(v.handle)
                    .into_iter()
                    .chain([0.5, 0.25, 0.125].into_iter().flat_map(fifo_double)),
            );
            fifo_record(
                &mut wire,
                5,
                fifo_handle(w.handle)
                    .into_iter()
                    .chain(vec4.map(f32::to_bits)),
            );
            fifo_record(
                &mut wire,
                6,
                fifo_handle(m.handle)
                    .into_iter()
                    .chain([0])
                    .chain(mat3.map(f32::to_bits)),
            );
            fifo_record(
                &mut wire,
                7,
                fifo_handle(n.handle)
                    .into_iter()
                    .chain([0])
                    .chain(mat4.map(f32::to_bits)),
            );
            fifo_record(&mut wire, 8, [TRIANGLES, 0, 3]);
            // Start a new slab as if the first one overflowed here. No
            // transport-induced barrier can invalidate the repeat proof.
            let split = wire.len();
            fifo_record(
                &mut wire,
                4,
                fifo_handle(v.handle)
                    .into_iter()
                    .chain(vector.map(f32::to_bits)),
            );
            fifo_record(&mut wire, 8, [TRIANGLES, 0, 3]);
            fifo_record(&mut wire, 9, [TRIANGLES, 3, 0x1401, 0, 0]);
            fifo_record(&mut wire, 16, [0x0b71]);
            vector.fill(-1.);
            mat4.fill(-1.);
            assert_eq!(h.drain(&mut wire[..split]), OK);
            assert_eq!(&wire[vao_ack..vao_ack + 4], &1u32.to_le_bytes());
            assert_eq!(h.drain(&mut wire[split..]), OK);
        } else {
            h.op("useProgram", &[program]);
            assert_eq!(h.op("bindVertexArrayOES", &[vao]).number, 1.);
            h.op("bindBuffer", &[RfValue::number(target), index]);
            h.op("viewport", &numbers([0, 0, 16, 12]));
            h.op("enable", &numbers([0x0b71]));
            let flag = |on: bool| RfValue {
                tag: BOOL,
                number: u32::from(on).into(),
                ..Default::default()
            };
            h.op("depthMask", &[flag(false)]);
            h.op(
                "colorMask",
                &[flag(true), flag(false), flag(true), flag(true)],
            );
            h.op("clear", &numbers([0x4000]));
            h.set(s, 0.25);
            unsafe {
                assert_eq!(rf_native_uniform1i(h.ctx, i.handle, -13), OK);
                h.op(
                    "uniform3f",
                    &[
                        v,
                        RfValue::number(0.5),
                        RfValue::number(0.25),
                        RfValue::number(0.125),
                    ],
                );
                assert_eq!(rf_native_uniform4fv(h.ctx, w.handle, vec4.as_ptr(), 4), OK);
                assert_eq!(
                    rf_native_uniform_matrix3fv(h.ctx, m.handle, 0, mat3.as_ptr(), 9),
                    OK
                );
                assert_eq!(
                    rf_native_uniform_matrix4fv(h.ctx, n.handle, 0, mat4.as_ptr(), 16),
                    OK
                );
                assert_eq!(h.array(0, 3), OK);
                assert_eq!(rf_native_uniform3fv(h.ctx, v.handle, vector.as_ptr()), OK);
                assert_eq!(h.array(0, 3), OK);
                assert_eq!(rf_native_draw_elements(h.ctx, TRIANGLES, 3, 0x1401, 0.), OK);
            }
            h.op("disable", &numbers([0x0b71]));
        }
        assert_eq!(h.error(), 0);
        let integer = h.op("getUniform", &[program, i]).number;
        (mem::take(&mut h.rec.events), integer)
    }
    let direct = exercise(false);
    let batch = exercise(true);
    assert_eq!(batch, direct);
    assert_eq!(batch.1, -13.);
    let draws: Vec<_> = batch
        .0
        .iter()
        .filter(|event| matches!(event, Event::Draw { .. } | Event::Repeat { .. }))
        .collect();
    assert!(matches!(
        draws[..],
        [
            Event::Draw { .. },
            Event::Repeat { changed: true, .. },
            Event::Draw {
                index_type: 0x1401,
                ..
            }
        ]
    ));
}

#[test]
fn native_batch_keeps_validation_errors_and_drops_execution_after_loss() {
    let mut h = Harness::new(3);
    h.scalar_program(1);
    h.vertices(&[0; 24]);
    h.op("enableVertexArrayObjects", &[]);
    h.rec.events.clear();
    let mut wire = Vec::new();
    fifo_record(&mut wire, 8, [TRIANGLES, u32::MAX, 3]);
    fifo_record(&mut wire, 8, [TRIANGLES, 0, 3]);
    assert_eq!(h.drain(&mut wire), OK);
    assert_eq!(h.error(), INVALID_VALUE);
    assert!(h.rec.events.iter().any(|e| matches!(e, Event::Draw { .. })));
    h.rec.events.clear();
    h.rec.decline_repeat = true;
    h.rec.fail_draw = true;
    wire.clear();
    fifo_record(&mut wire, 8, [TRIANGLES, 0, 3]);
    fifo_record(&mut wire, 12, [0; 4]);
    fifo_record(&mut wire, 25, [0x4000]);
    fifo_record(&mut wire, 8, [TRIANGLES, u32::MAX, 3]);
    assert_eq!(h.drain(&mut wire), DEVICE_FAILED);
    assert_eq!(&wire[32..36], &[0; 4]);
    assert_eq!(h.op("isContextLost", &[]).number, 1.);
    assert_eq!(h.error(), 0x9242);
    assert_eq!(h.error(), 0);
    assert!(h.rec.events.is_empty());
}

#[test]
fn native_batch_hot_state_is_fifo_with_draws_clears_and_queries() {
    fn exercise(batched: bool) -> Vec<Event> {
        let mut h = Harness::new(5);
        h.scalar_program(1);
        h.vertices(&[0; 24]);
        let n = |value: u32| RfValue::number(value);
        let fbo = h.op("createFramebuffer", &[]);
        let floats = |values: &[f32]| values.iter().map(|v| v.to_bits()).collect::<Vec<_>>();
        let args = |values: &[f32]| {
            values
                .iter()
                .map(|v| RfValue::number(*v))
                .collect::<Vec<_>>()
        };
        let mut wire = Vec::new();
        let mut call = |op: u32, name: &str, words: Vec<u32>, values: &[RfValue]| {
            if batched {
                fifo_record(&mut wire, op, words);
            } else {
                h.op(name, values);
            }
        };
        call(
            26,
            "vertexAttribPointer",
            [0, 2, FLOAT, 1, 8]
                .into_iter()
                .chain(fifo_double(0.))
                .collect(),
            &[
                n(0),
                n(2),
                n(FLOAT),
                RfValue {
                    tag: BOOL,
                    number: 1.,
                    ..Default::default()
                },
                n(8),
                n(0),
            ],
        );
        call(27, "enableVertexAttribArray", vec![0], &[n(0)]);
        call(
            29,
            "bindFramebuffer",
            fifo_handle(fbo.handle)
                .into_iter()
                .chain([FRAMEBUFFER])
                .collect(),
            &[n(FRAMEBUFFER), fbo],
        );
        call(
            29,
            "bindFramebuffer",
            vec![0, 0, 0, FRAMEBUFFER],
            &[n(FRAMEBUFFER), RfValue::default()],
        );
        call(30, "blendEquation", vec![0x800a], &[n(0x800a)]);
        call(
            31,
            "blendFuncSeparate",
            vec![0x302, 0x303, 1, 0],
            &numbers([0x302, 0x303, 1, 0]),
        );
        call(
            32,
            "blendEquationSeparate",
            vec![0x800b, 0x8006],
            &numbers([0x800b, 0x8006]),
        );
        call(
            33,
            "clearColor",
            floats(&[0.25, -1., 0.75, 1.]),
            &args(&[0.25, -1., 0.75, 1.]),
        );
        call(34, "clearDepth", floats(&[0.75]), &args(&[0.75]));
        call(
            35,
            "clearStencil",
            vec![(-257i32) as u32],
            &[RfValue::number(-257.)],
        );
        call(36, "stencilMask", vec![0x8765_4321], &[n(0x8765_4321)]);
        call(37, "polygonOffset", floats(&[-2.5, 3.]), &args(&[-2.5, 3.]));
        call(
            38,
            "depthRange",
            floats(&[0.25, 0.75]),
            &args(&[0.25, 0.75]),
        );
        call(
            39,
            "blendColor",
            floats(&[0.25, 0.5, 0.75, 1.]),
            &args(&[0.25, 0.5, 0.75, 1.]),
        );
        call(15, "enable", vec![0x0be2], &[n(0x0be2)]);
        call(25, "clear", vec![0x4000], &[n(0x4000)]);
        call(
            8,
            "drawArrays",
            vec![TRIANGLES, 0, 3],
            &numbers([TRIANGLES, 0, 3]),
        );
        call(28, "disableVertexAttribArray", vec![0], &[n(0)]);
        call(
            8,
            "drawArrays",
            vec![TRIANGLES, 0, 3],
            &numbers([TRIANGLES, 0, 3]),
        );
        call(
            26,
            "vertexAttribPointer",
            [0, 2, FLOAT, 0, 8]
                .into_iter()
                .chain(fifo_double(-8.))
                .collect(),
            &[
                n(0),
                n(2),
                n(FLOAT),
                RfValue {
                    tag: BOOL,
                    ..Default::default()
                },
                n(8),
                RfValue::number(-8.),
            ],
        );
        call(30, "blendEquation", vec![u32::MAX], &[n(u32::MAX)]);
        if batched {
            assert_eq!(h.drain(&mut wire), OK);
        }
        assert_eq!(h.op("getVertexAttrib", &numbers([0, 0x8624])).number, 8.0);
        assert_eq!(h.op("getParameter", &[n(0x8ca6)]).tag, NULL);
        assert_eq!(h.error(), INVALID_VALUE);
        assert_eq!(h.error(), INVALID_ENUM);
        assert_eq!(h.error(), 0);
        assert!(h
            .rec
            .events
            .iter()
            .any(|event| matches!(event, Event::Clear([0.25, 0., 0.75, 1.], ..))));
        assert_eq!(
            h.rec
                .events
                .iter()
                .filter(|event| matches!(event, Event::Draw { .. }))
                .count(),
            2
        );
        mem::take(&mut h.rec.events)
    }
    assert_eq!(exercise(true), exercise(false));
}

#[test]
fn native_batch_rejects_malformed_records_and_keeps_only_the_valid_prefix() {
    let h = Harness::new(1);
    assert_eq!(
        unsafe { rf_native_drain_batch(h.ctx, std::ptr::null_mut(), 1) },
        INVALID_ABI
    );
    assert_eq!(h.drain(&mut []), OK);
    for op in [0, 40, u32::MAX] {
        assert_eq!(h.drain(&mut op.to_le_bytes()), INVALID_ABI);
    }
    for len in 1..88 {
        let mut wire = [0; 88];
        wire[0] = 7;
        assert_eq!(h.drain(&mut wire[..len]), INVALID_ABI);
    }
    let mut wire = Vec::new();
    fifo_record(&mut wire, 15, [0x0b71]);
    wire.extend_from_slice(&[9, 0, 0, 0]);
    assert_eq!(h.drain(&mut wire), INVALID_ABI);
    assert_eq!(h.op("isEnabled", &numbers([0x0b71])).number, 1.);
}

#[test]
fn native_batch_releases_deleted_program_only_after_switch_and_resizes_after_older_draw() {
    let mut h = Harness::new(9);
    let (old, _) = h.scalar_program(42);
    let new = h.op("createProgram", &[]);
    h.commit_program(new, 43, true);
    h.vertices(&[0; 24]);
    h.op("deleteProgram", &[old]);
    assert_eq!(h.op("takeReleases", &[]).tag, NULL);
    let mut wire = Vec::new();
    fifo_record(&mut wire, 8, [TRIANGLES, 0, 3]);
    assert_eq!(h.drain(&mut wire), OK);
    assert_eq!(h.op("takeReleases", &[]).tag, NULL);
    assert_eq!(h.drain(&mut wire), OK);
    assert!(matches!(h.rec.events.last(), Some(Event::Repeat { .. })));
    assert_eq!(unsafe { rf_native_resize(h.ctx, 20, 24) }, OK);
    wire.clear();
    fifo_record(&mut wire, 13, fifo_handle(new.handle));
    fifo_record(&mut wire, 8, [TRIANGLES, 0, 3]);
    assert_eq!(h.drain(&mut wire), OK);
    let releases = h.op("takeReleases", &[]);
    assert_eq!((releases.tag, releases.len), (LIST, 1));
    assert_eq!(h.op("takeReleases", &[]).tag, NULL);
    let ordered: Vec<_> = h
        .rec
        .events
        .drain(..)
        .filter_map(|event| match event {
            Event::Draw {
                artifact, target, ..
            } => Some((artifact, target.width, target.height)),
            Event::Barrier(RESIZE) => Some((0, 0, 0)),
            _ => None,
        })
        .collect();
    assert_eq!(ordered, [(42, 16, 12), (0, 0, 0), (43, 20, 24)]);
}
