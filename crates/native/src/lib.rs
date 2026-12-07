//! In-process, thread-confined bridge to the same ContextCore used by Wasm.
//! Safety contract for all exported functions is in native/include/refral_native.h.
#![allow(clippy::missing_safety_doc)]

mod abi;
mod batch;
mod resources;
pub use abi::*;
pub use batch::rf_native_drain_batch;
use refral_core::*;
use resources::Sampled;
use std::{ffi::c_void, mem, slice, str};

pub struct RfContext {
    core: ContextCore,
    exec: RfExecutorV1,
    attributes: Vec<AttributeDraw>,
    previous_attributes: Vec<AttributeDraw>,
    previous_geometry: Option<DrawGeometryReference>,
    sampled: Sampled,
    previous_fragment: Option<(ObjectHandle, u64, u64)>,
    repeat_open: bool,
    alpha: bool,
    depth: bool,
    stencil: bool,
    float32_filterable: bool,
    depth_clip_control: bool,
    width: u32,
    height: u32,
}

impl From<ObjectHandle> for RfHandle {
    fn from(h: ObjectHandle) -> Self {
        Self {
            kind: h.kind as u32,
            context_id: h.context_id,
            slot: h.slot,
            generation: h.generation,
        }
    }
}
impl RfHandle {
    fn object(self) -> Option<ObjectHandle> {
        let kind = match self.kind {
            1 => ObjectKind::Buffer,
            2 => ObjectKind::Shader,
            3 => ObjectKind::Program,
            4 => ObjectKind::UniformLocation,
            5 => ObjectKind::Texture,
            6 => ObjectKind::Renderbuffer,
            7 => ObjectKind::Framebuffer,
            8 => ObjectKind::VertexArray,
            _ => return None,
        };
        Some(ObjectHandle {
            kind,
            context_id: self.context_id,
            slot: self.slot,
            generation: self.generation,
        })
    }
    fn buffer(self) -> Option<BufferHandle> {
        (self.kind == 1).then_some(BufferHandle {
            context_id: self.context_id,
            slot: self.slot,
            generation: self.generation,
        })
    }
}

impl RfBytes {
    unsafe fn bytes<'a>(self) -> Option<&'a [u8]> {
        unsafe { view(self.data, self.len) }
    }
}
unsafe fn view<'a, T>(ptr: *const T, len: usize) -> Option<&'a [T]> {
    if len == 0 {
        return Some(&[]);
    }
    if ptr.is_null() || !ptr.is_aligned() || len > isize::MAX as usize / mem::size_of::<T>() {
        return None;
    }
    Some(unsafe { slice::from_raw_parts(ptr, len) })
}

impl RfValue {
    fn number(n: impl Into<f64>) -> Self {
        Self {
            tag: NUMBER,
            number: n.into(),
            ..Self::default()
        }
    }
    fn boolean(b: bool) -> Self {
        Self {
            tag: BOOL,
            number: u32::from(b).into(),
            ..Self::default()
        }
    }
    fn handle(h: ObjectHandle) -> Self {
        Self {
            tag: HANDLE,
            handle: h.into(),
            ..Self::default()
        }
    }
    fn range<T>(tag: u32, range: &[T]) -> Self {
        Self {
            tag,
            data: range.as_ptr().cast(),
            len: range.len(),
            ..Self::default()
        }
    }
    fn group(tag: u32, values: &[Self]) -> Self {
        Self::range(tag, values)
    }
    unsafe fn argument(self) -> Option<Argument> {
        Some(match self.tag {
            NULL => Argument::Null,
            NUMBER => Argument::Number(self.number),
            BOOL => Argument::Boolean(self.number != 0.0),
            HANDLE => Argument::Handle(self.handle.object()?),
            UTF16 => Argument::Text(unsafe { view(self.data.cast(), self.len)? }.to_vec()),
            F32 => Argument::Floats(unsafe { view(self.data.cast(), self.len)? }.to_vec()),
            I32 => Argument::Ints(unsafe { view(self.data.cast(), self.len)? }.to_vec()),
            _ => return None,
        })
    }
}

impl From<StencilFace> for RfStencilFace {
    fn from(s: StencilFace) -> Self {
        Self {
            func: s.func,
            reference: s.reference,
            compare_mask: s.value_mask,
            write_mask: s.write_mask,
            fail: s.fail,
            depth_fail: s.depth_fail,
            pass: s.pass,
        }
    }
}

impl From<RasterState> for RfRaster {
    fn from(r: RasterState) -> Self {
        let flags = [
            r.scissor_test,
            r.depth_test,
            r.depth_mask,
            r.blend,
            r.cull,
            r.polygon_offset_fill,
            r.stencil_test,
            r.depth_clamp,
        ]
        .iter()
        .enumerate()
        .fold(0, |acc, (i, &enabled)| acc | (u32::from(enabled) << i));
        let color_mask = r
            .color_mask
            .iter()
            .enumerate()
            .fold(0, |acc, (i, &enabled)| acc | (u32::from(enabled) << i));
        Self {
            viewport: r.viewport,
            scissor: r.scissor,
            flags,
            color_mask,
            depth_func: r.depth_func,
            cull_face: r.cull_face,
            front_face: r.front_face,
            depth_range: r.depth_range,
            blend_color: r.blend_color,
            blend_src_rgb: r.blend_src_rgb,
            blend_dst_rgb: r.blend_dst_rgb,
            blend_src_alpha: r.blend_src_alpha,
            blend_dst_alpha: r.blend_dst_alpha,
            blend_equation_rgb: r.blend_equation_rgb,
            blend_equation_alpha: r.blend_equation_alpha,
            polygon_offset_factor: r.polygon_offset_factor,
            polygon_offset_units: r.polygon_offset_units,
            polygon_offset_clamp: r.polygon_offset_clamp,
            stencil_front: r.stencil_front.into(),
            stencil_back: r.stencil_back.into(),
        }
    }
}

const VERSION: u32 = 8;
#[no_mangle]
pub extern "C" fn rf_native_abi_version() -> u32 {
    VERSION
}

#[no_mangle]
pub unsafe extern "C" fn rf_native_layout(out: *mut u32, len: usize) -> usize {
    macro_rules! layout {
        ($($ty:ident { $($field:ident),* }),* $(,)?) => {
            [$(mem::size_of::<$ty>() as u32, mem::align_of::<$ty>() as u32,
                $(mem::offset_of!($ty, $field) as u32,)*)*]
        }
    }
    let fields = layout! {
        RfBytes { data, len }, RfHandle { kind, context_id, slot, generation },
        RfValue { tag, aux, number, handle, data, len },
        RfBuffer { handle, storage_generation, content_version, bytes },
        RfAttribute { buffer, offset, location, shader_type, size, ty, normalized, stride, constant },
        RfStencilFace { func, reference, compare_mask, write_mask, fail, depth_fail, pass },
        RfRaster { viewport, scissor, flags, color_mask, depth_func, cull_face, front_face, depth_range, blend_color,
            blend_src_rgb, blend_dst_rgb, blend_src_alpha, blend_dst_alpha, blend_equation_rgb,
            blend_equation_alpha, polygon_offset_factor, polygon_offset_units, polygon_offset_clamp, stencil_front, stencil_back },
        RfTarget { width, height, is_default, has_depth, opaque, has_stencil, color, color_renderbuffer, depth_stencil },
        RfTextureVersion { texture, storage_generation, content_version, image_target, level },
        RfRenderbufferAttachment { renderbuffer, storage_generation, format },
        RfSampledTexture { images, image_count, cube, levels, min_filter, mag_filter, wrap_s, wrap_t },
        RfResourceOp { kind, texel_format, version, previous, source, source_x, source_y, x, y, width, height,
            texture_width, texture_height, format, ty, data },
        RfDrawPlan { raster, target, program, link_generation, fragment_version, artifact, mode, first, count,
            vertex_count, index_type, index_offset, index, attributes, attribute_count, vertex, fragment,
            sampled, sampled_count, sampled_previous, fragment_adjacent, geometry_adjacent },
        RfRepeatDraw { first, count, vertex, vertex_changed },
        RfClearPlan { raster, target, mask, color, depth, stencil },
        RfReadPlan { target, x, y, width, height, destination_offset, destination_stride, required_bytes },
        RfVariable { name, ty, size, location, vertex_offset, fragment_offset, array_stride, matrix_stride },
        RfLayout { attributes, uniforms, attribute_count, uniform_count, vertex_bytes, fragment_bytes, samplers, sampler_count },
        RfExecutorV1 { abi_version, struct_bytes, host, accept_draw, accept_repeat, accept_clear, barrier, read, publish_resource },
        RfContextOptions { context_id, width, height, alpha, depth, attribute_limit, texture_dimension, float32_filterable, buffer_limit, stencil, depth_clip_control },
    };
    if !out.is_null() && len >= fields.len() {
        unsafe { out.copy_from_nonoverlapping(fields.as_ptr(), fields.len()) };
    }
    fields.len()
}

#[no_mangle]
pub unsafe extern "C" fn rf_native_create(
    options: *const RfContextOptions,
    exec: *const RfExecutorV1,
) -> *mut RfContext {
    let (Some(options), Some(prefix)) = (unsafe { options.as_ref() }, unsafe {
        view(exec.cast::<u32>(), 2)
    }) else {
        return std::ptr::null_mut();
    };
    if prefix != [VERSION, mem::size_of::<RfExecutorV1>() as u32] || !exec.is_aligned() {
        return std::ptr::null_mut();
    }
    let exec = unsafe { &*exec };
    if exec.accept_draw.is_none()
        || exec.accept_clear.is_none()
        || exec.barrier.is_none()
        || exec.read.is_none()
        || exec.publish_resource.is_none()
        || options.texture_dimension == 0
    {
        return std::ptr::null_mut();
    }
    let Ok(mut core) = ContextCore::new(options.context_id, options.buffer_limit) else {
        return std::ptr::null_mut();
    };
    let (alpha, depth, stencil) = (options.alpha != 0, options.depth != 0, options.stencil != 0);
    core.configure_surface(options.width, options.height);
    core.configure_context_attributes(alpha, depth, stencil);
    core.configure_attribute_limit(options.attribute_limit as usize);
    core.configure_texture_dimension(options.texture_dimension);
    Box::into_raw(Box::new(RfContext {
        core,
        exec: *exec,
        attributes: Vec::new(),
        previous_attributes: Vec::new(),
        previous_geometry: None,
        sampled: Sampled::default(),
        previous_fragment: None,
        repeat_open: false,
        alpha,
        depth,
        stencil,
        float32_filterable: options.float32_filterable != 0,
        depth_clip_control: options.depth_clip_control != 0,
        width: options.width,
        height: options.height,
    }))
}

#[no_mangle]
pub unsafe extern "C" fn rf_native_drop(context: *mut RfContext) {
    if !context.is_null() {
        let mut ctx = unsafe { Box::from_raw(context) };
        ctx.barrier(DISCARD);
        ctx.core.dispose();
    }
}

impl RfContext {
    fn status(&mut self, status: u32) -> u32 {
        match status {
            DEVICE_FAILED => {
                self.close_repeat();
                self.invalidate_adjacency();
                self.core.mark_lost();
            }
            ALLOCATION_FAILED => {
                self.close_repeat();
                self.invalidate_adjacency();
                self.core.record_error(refral_core::OUT_OF_MEMORY);
                return OK;
            }
            _ => {}
        }
        status
    }
    fn close_repeat(&mut self) {
        if self.repeat_open {
            self.core.finish_draw_reply();
            self.repeat_open = false;
        }
    }
    fn barrier(&mut self, reason: u32) -> u32 {
        self.close_repeat();
        if reason != BREAK {
            self.invalidate_adjacency();
        }
        if self.core.is_context_lost() {
            return OK;
        }
        let result = unsafe { self.exec.barrier.unwrap()(self.exec.host, reason) };
        self.status(result)
    }
    fn invalidate_adjacency(&mut self) {
        self.sampled.previous.clear();
        self.previous_fragment = None;
        self.previous_geometry = None;
    }
    fn target(&self, t: TargetSnapshot) -> RfTarget {
        if t.is_default {
            return RfTarget {
                width: t.width,
                height: t.height,
                is_default: 1,
                has_depth: self.depth.into(),
                has_stencil: self.stencil.into(),
                opaque: (!self.alpha).into(),
                ..RfTarget::default()
            };
        }
        let depth_stencil = t.depth.map_or_else(RfRenderbufferAttachment::default, |a| {
            RfRenderbufferAttachment {
                renderbuffer: a.renderbuffer.into(),
                storage_generation: a.storage_generation,
                format: a.format,
            }
        });
        RfTarget {
            width: t.width,
            height: t.height,
            is_default: 0,
            has_depth: matches!(depth_stencil.format, 0x81a5 | 0x84f9).into(),
            has_stencil: matches!(depth_stencil.format, 0x8d48 | 0x84f9).into(),
            opaque: (t.color_texture_opaque
                || t.color_renderbuffer.is_some_and(|r| r.format == 0x8d62))
            .into(),
            color: t.color.map_or_else(RfTextureVersion::default, Into::into),
            color_renderbuffer: t.color_renderbuffer.map_or_else(
                RfRenderbufferAttachment::default,
                |a| RfRenderbufferAttachment {
                    renderbuffer: a.renderbuffer.into(),
                    storage_generation: a.storage_generation,
                    format: a.format,
                },
            ),
            depth_stencil,
        }
    }
    fn buffer(&self, metadata: BufferMetadata) -> Option<RfBuffer> {
        Some(RfBuffer {
            handle: ObjectHandle::from(metadata.handle).into(),
            storage_generation: metadata.storage_generation,
            content_version: metadata.content_version,
            bytes: self.core.draw_buffer_bytes_exact(metadata)?.into(),
        })
    }
    fn draw(&mut self, indexed: bool, numbers: [f64; 4]) -> u32 {
        if self.core.is_context_lost() {
            return OK;
        }
        if let Some(repeat) = self.exec.accept_repeat {
            if let Some(row) = self.core.repeated_draw_range(indexed, numbers) {
                let draw = RfRepeatDraw {
                    first: row.first,
                    count: row.count,
                    vertex: row.vertex.into(),
                    vertex_changed: row.vertex_changed.into(),
                };
                let status = unsafe { repeat(self.exec.host, &draw) };
                if status != UNSUPPORTED {
                    if status == OK && draw.vertex_changed != 0 {
                        self.core.accept_repeated_draw();
                    }
                    return self.status(status);
                }
            }
        }
        self.close_repeat();
        let Some(draw) = self.core.plan_draw(
            indexed,
            numbers,
            Some((&self.sampled.signature, &self.sampled.previous)),
            self.previous_geometry,
            &mut self.attributes,
        ) else {
            self.invalidate_adjacency();
            return self.barrier(BREAK);
        };
        let mut s = draw.snapshot;
        let [x, y, w, h] = s.state.viewport.map(i64::from);
        let viewport_skips = w == 0
            || h == 0
            || x >= i64::from(s.target.width)
            || y >= i64::from(s.target.height)
            || x + w <= 0
            || y + h <= 0;
        let eligible = s.count != 0
            && s.target.width != 0
            && s.target.height != 0
            && self.core.prepare_color_write(&s.target);
        let status = if !eligible {
            self.invalidate_adjacency();
            self.barrier(BREAK)
        } else {
            let (before, after) = self.core.take_resource_operations();
            debug_assert!(after.is_empty());
            let status = self.publish_resources(&before);
            let result = if status == OK {
                self.publish_draw(&s, draw.texture_hit, draw.geometry_hit)
            } else {
                status
            };
            if result == OK {
                self.core.finish_color_write(&s.target);
                let (before, after) = self.core.take_resource_operations();
                debug_assert!(before.is_empty());
                self.publish_writes(&after)
            } else {
                self.invalidate_adjacency();
                result
            }
        };
        if status == OK && eligible && !viewport_skips {
            self.previous_geometry = Some((draw.geometry_key, s.indices));
            if !draw.geometry_hit {
                mem::swap(&mut self.previous_attributes, &mut s.attributes);
            }
            if !draw.texture_hit {
                self.core
                    .capture_texture_signature(&s, &mut self.sampled.signature);
                self.sampled.previous = mem::take(&mut s.textures);
            }
            self.previous_fragment = (s.fragment_uniform_version != u64::MAX).then_some((
                s.program,
                s.link_generation,
                s.fragment_uniform_version,
            ));
            // Offscreen writes must each
            // publish a target plan followed by their exact version advance.
            if s.target.is_default && self.exec.accept_repeat.is_some() && !matches!(s.mode, 2 | 6)
            // Host expands LINE_LOOP and TRIANGLE_FAN.
            {
                self.core.begin_draw_reply();
                self.repeat_open = true;
                self.core.arm_repeat_draw(indexed, numbers, &s);
            }
        } else {
            self.invalidate_adjacency();
        }
        s.attributes.clear();
        self.attributes = s.attributes;
        self.status(status)
    }
    fn publish_draw(
        &mut self,
        s: &DrawSnapshot<()>,
        sampled_previous: bool,
        geometry_adjacent: bool,
    ) -> u32 {
        let mut attributes = [RfAttribute::default(); 16];
        let descriptors = if geometry_adjacent {
            &self.previous_attributes
        } else {
            &s.attributes
        };
        if descriptors.len() > attributes.len() {
            return UNSUPPORTED;
        }
        for (out, a) in attributes.iter_mut().zip(descriptors) {
            let buffer = if let Some(meta) = a.data {
                let Some(buffer) = self.buffer(meta) else {
                    return INVALID_ABI;
                };
                buffer
            } else {
                RfBuffer::default()
            };
            *out = RfAttribute {
                buffer,
                offset: a.offset,
                location: a.location,
                shader_type: a.shader_type,
                size: a.size,
                ty: a.ty,
                normalized: a.normalized.into(),
                stride: a.stride,
                constant: a.constant,
            };
        }
        let (index_type, index_offset, index) = if let Some((meta, ty, offset)) = s.indices {
            let Some(index) = self.buffer(meta) else {
                return INVALID_ABI;
            };
            (ty, offset, index)
        } else {
            (0, 0, RfBuffer::default())
        };
        let target = self.target(s.target);
        let (vertex, fragment) = self.core.draw_uniforms(s);
        let Some(sampled) = self.sampled.resolve(&s.textures) else {
            return ALLOCATION_FAILED;
        };
        let fragment_adjacent = self.previous_fragment
            == Some((s.program, s.link_generation, s.fragment_uniform_version));
        let plan = RfDrawPlan {
            raster: s.state.into(),
            target,
            program: s.program.into(),
            link_generation: s.link_generation,
            fragment_version: s.fragment_uniform_version,
            artifact: s.artifact_id,
            mode: s.mode,
            first: s.first,
            count: s.count,
            vertex_count: s.vertex_count,
            index_type,
            index_offset,
            index,
            attributes: attributes.as_ptr(),
            attribute_count: descriptors.len(),
            vertex: vertex.into(),
            fragment: fragment.into(),
            sampled: sampled.as_ptr(),
            sampled_count: sampled.len(),
            sampled_previous: sampled_previous.into(),
            fragment_adjacent: fragment_adjacent.into(),
            geometry_adjacent: geometry_adjacent.into(),
        };
        unsafe { self.exec.accept_draw.unwrap()(self.exec.host, &plan) }
    }
    fn clear(&mut self, s: ClearSnapshot) -> u32 {
        let plan = RfClearPlan {
            raster: s.state.into(),
            target: self.target(s.target),
            mask: s.mask,
            color: s.color,
            depth: s.depth,
            stencil: s.state.stencil_clear as u32 & 255,
        };
        unsafe { self.exec.accept_clear.unwrap()(self.exec.host, &plan) }
    }
}

#[no_mangle]
pub unsafe extern "C" fn rf_native_uniform1f(
    context: *mut RfContext,
    location: RfHandle,
    value: f64,
) -> u32 {
    let Some(ctx) = (unsafe { context.as_mut() }) else {
        return INVALID_ABI;
    };
    ctx.core.set_uniform_typed(
        location.object(),
        UniformSetter::Float(UniformWidth::One),
        false,
        UniformInput::Scalar([value, 0.0, 0.0, 0.0]),
    );
    OK
}
#[no_mangle]
pub unsafe extern "C" fn rf_native_uniform1i(
    context: *mut RfContext,
    location: RfHandle,
    value: i32,
) -> u32 {
    let Some(ctx) = (unsafe { context.as_mut() }) else {
        return INVALID_ABI;
    };
    ctx.core.set_uniform_typed(
        location.object(),
        UniformSetter::Int(UniformWidth::One),
        false,
        UniformInput::Scalar([value.into(), 0.0, 0.0, 0.0]),
    );
    OK
}

#[no_mangle]
pub unsafe extern "C" fn rf_native_uniform3fv(
    context: *mut RfContext,
    location: RfHandle,
    values: *const f32,
) -> u32 {
    let (Some(ctx), Some(values)) = (unsafe { context.as_mut() }, unsafe { view(values, 3) })
    else {
        return INVALID_ABI;
    };
    ctx.core.set_uniform_typed(
        location.object(),
        UniformSetter::FloatList(UniformWidth::Three),
        false,
        UniformInput::Floats(values),
    );
    OK
}

unsafe fn uniform_float_span(
    context: *mut RfContext,
    location: RfHandle,
    transpose: bool,
    setter: UniformSetter,
    values: *const f32,
    len: usize,
) -> u32 {
    let (Some(ctx), Some(values)) = (unsafe { context.as_mut() }, unsafe { view(values, len) })
    else {
        return INVALID_ABI;
    };
    ctx.core.set_uniform_typed(
        location.object(),
        setter,
        transpose,
        UniformInput::Floats(values),
    );
    OK
}

#[no_mangle]
pub unsafe extern "C" fn rf_native_uniform4fv(
    context: *mut RfContext,
    location: RfHandle,
    values: *const f32,
    len: usize,
) -> u32 {
    unsafe {
        uniform_float_span(
            context,
            location,
            false,
            UniformSetter::FloatList(UniformWidth::Four),
            values,
            len,
        )
    }
}

#[no_mangle]
pub unsafe extern "C" fn rf_native_uniform_matrix3fv(
    context: *mut RfContext,
    location: RfHandle,
    transpose: u32,
    values: *const f32,
    len: usize,
) -> u32 {
    unsafe {
        uniform_float_span(
            context,
            location,
            transpose != 0,
            UniformSetter::Matrix3,
            values,
            len,
        )
    }
}

#[no_mangle]
pub unsafe extern "C" fn rf_native_uniform_matrix4fv(
    context: *mut RfContext,
    location: RfHandle,
    transpose: u32,
    values: *const f32,
    len: usize,
) -> u32 {
    unsafe {
        uniform_float_span(
            context,
            location,
            transpose != 0,
            UniformSetter::Matrix4,
            values,
            len,
        )
    }
}

#[no_mangle]
pub unsafe extern "C" fn rf_native_buffer_sub_data(
    context: *mut RfContext,
    target: u32,
    offset: f64,
    bytes: RfBytes,
) -> u32 {
    let (Some(ctx), Some(bytes)) = (unsafe { context.as_mut() }, unsafe { bytes.bytes() }) else {
        return INVALID_ABI;
    };
    let status = ctx.barrier(BREAK);
    if status == OK {
        ctx.core.buffer_sub_data(target, offset, bytes);
    }
    status
}

unsafe fn texture_upload(
    context: *mut RfContext,
    sub_image: bool,
    numbers: [f64; 8],
    pixels: RfValue,
) -> u32 {
    let (Some(ctx), Some(source)) = (unsafe { context.as_mut() }, unsafe {
        pixels.pixel_source()
    }) else {
        return INVALID_ABI;
    };
    let status = ctx.barrier(BREAK);
    if status != OK {
        return status;
    }
    let reply = ctx.core.upload_texture(sub_image, numbers, source);
    ctx.publish_reply(reply, Output(None, std::ptr::null_mut()))
}

#[no_mangle]
pub unsafe extern "C" fn rf_native_tex_image_2d(
    context: *mut RfContext,
    target: u32,
    level: i32,
    internal_format: u32,
    width: i32,
    height: i32,
    border: i32,
    format: u32,
    ty: u32,
    pixels: RfValue,
) -> u32 {
    unsafe {
        texture_upload(
            context,
            false,
            [
                target.into(),
                level.into(),
                internal_format.into(),
                width.into(),
                height.into(),
                border.into(),
                format.into(),
                ty.into(),
            ],
            pixels,
        )
    }
}

#[no_mangle]
pub unsafe extern "C" fn rf_native_tex_sub_image_2d(
    context: *mut RfContext,
    target: u32,
    level: i32,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    format: u32,
    ty: u32,
    pixels: RfValue,
) -> u32 {
    unsafe {
        texture_upload(
            context,
            true,
            [
                target.into(),
                level.into(),
                x.into(),
                y.into(),
                width.into(),
                height.into(),
                format.into(),
                ty.into(),
            ],
            pixels,
        )
    }
}

#[no_mangle]
pub unsafe extern "C" fn rf_native_draw_arrays(
    context: *mut RfContext,
    mode: u32,
    first: i32,
    count: i32,
) -> u32 {
    let Some(ctx) = (unsafe { context.as_mut() }) else {
        return INVALID_ABI;
    };
    ctx.draw(false, [mode.into(), first.into(), count.into(), 0.0])
}
#[no_mangle]
pub unsafe extern "C" fn rf_native_draw_elements(
    context: *mut RfContext,
    mode: u32,
    count: i32,
    ty: u32,
    offset: f64,
) -> u32 {
    let Some(ctx) = (unsafe { context.as_mut() }) else {
        return INVALID_ABI;
    };
    ctx.draw(true, [mode.into(), count.into(), ty.into(), offset])
}
#[no_mangle]
pub unsafe extern "C" fn rf_native_resize(context: *mut RfContext, w: u32, h: u32) -> u32 {
    let Some(ctx) = (unsafe { context.as_mut() }) else {
        return INVALID_ABI;
    };
    let status = ctx.barrier(RESIZE);
    if status == OK {
        ctx.width = w;
        ctx.height = h;
        ctx.core.render_invoke(
            "setSurfaceSize",
            &[Argument::Number(w.into()), Argument::Number(h.into())],
        );
    }
    status
}
#[no_mangle]
pub unsafe extern "C" fn rf_native_read(
    context: *mut RfContext,
    x: u32,
    y: u32,
    width: u32,
    height: u32,
    out: *mut u8,
    len: usize,
) -> u32 {
    unsafe { read_pixels(context, [x, y, width, height], out, len, false) }
}

#[no_mangle]
pub unsafe extern "C" fn rf_native_read_default(
    context: *mut RfContext,
    x: u32,
    y: u32,
    width: u32,
    height: u32,
    out: *mut u8,
    len: usize,
) -> u32 {
    unsafe { read_pixels(context, [x, y, width, height], out, len, true) }
}

unsafe fn read_pixels(
    context: *mut RfContext,
    [x, y, width, height]: [u32; 4],
    out: *mut u8,
    len: usize,
    default: bool,
) -> u32 {
    let Some(ctx) = (unsafe { context.as_mut() }) else {
        return INVALID_ABI;
    };
    if ctx.core.is_context_lost() {
        return DEVICE_FAILED;
    }
    let Some(needed) = (width as usize)
        .checked_mul(height as usize)
        .and_then(|n| n.checked_mul(4))
        .filter(|&n| n <= len && (n == 0 || !out.is_null()))
    else {
        return INVALID_ABI;
    };
    let target = if default {
        RfTarget {
            width: ctx.width,
            height: ctx.height,
            is_default: 1,
            has_depth: ctx.depth.into(),
            opaque: (!ctx.alpha).into(),
            has_stencil: ctx.stencil.into(),
            ..RfTarget::default()
        }
    } else {
        let Reply::Target(target) = ctx.core.render_invoke("captureTarget", &[]) else {
            return INVALID_ABI;
        };
        ctx.target(target)
    };
    if x.checked_add(width)
        .is_none_or(|right| right > target.width)
        || y.checked_add(height).is_none_or(|top| top > target.height)
    {
        return INVALID_ABI;
    }
    if needed == 0 {
        return OK;
    }
    ctx.invalidate_adjacency();
    let status = ctx.barrier(BREAK);
    if status != OK {
        return status;
    }
    let plan = RfReadPlan {
        target,
        x,
        y,
        width,
        height,
        destination_offset: 0,
        destination_stride: u64::from(width) * 4,
        required_bytes: needed as u64,
    };
    let status = unsafe { ctx.exec.read.unwrap()(ctx.exec.host, &plan, out, needed) };
    ctx.status(status)
}

struct Output(Option<RfReplyFn>, *mut c_void);
impl Output {
    fn send(&self, value: RfValue) {
        if let Some(f) = self.0 {
            unsafe { f(self.1, &value) };
        }
    }
    fn reply(&self, reply: Reply) -> u32 {
        let group = |tag, values: &[RfValue]| self.send(RfValue::group(tag, values));
        match reply {
            Reply::Null => self.send(RfValue::default()),
            Reply::Boolean(b) => self.send(RfValue::boolean(b)),
            Reply::Number(n) => self.send(RfValue::number(n)),
            Reply::Handle(h) => self.send(RfValue::handle(h)),
            Reply::Handles(h) => group(
                LIST,
                &h.into_iter().map(RfValue::handle).collect::<Vec<_>>(),
            ),
            Reply::Text(v) => self.send(RfValue::range(UTF16, &v)),
            Reply::Floats(v) => self.send(RfValue::range(F32, &v)),
            Reply::Ints(v) => self.send(RfValue::range(I32, &v)),
            Reply::Booleans(v) => group(
                BOOL_LIST,
                &v.into_iter().map(RfValue::boolean).collect::<Vec<_>>(),
            ),
            Reply::Active(v) => group(
                ACTIVE,
                &[
                    RfValue::range(UTF8, v.name.as_bytes()),
                    RfValue::number(v.size),
                    RfValue::number(v.ty),
                ],
            ),
            Reply::Compile(v) => group(
                COMPILE,
                &[
                    RfValue::number(v.request_id),
                    RfValue::handle(v.shader),
                    RfValue::number(v.stage),
                    RfValue::range(UTF16, &v.source),
                    RfValue::number(v.extensions),
                ],
            ),
            Reply::Link(v) => {
                let entries: Vec<_> = v
                    .bindings
                    .iter()
                    .map(|(name, location)| {
                        [
                            RfValue::range(UTF8, name.as_bytes()),
                            RfValue::number(*location),
                        ]
                    })
                    .collect();
                let bindings: Vec<_> = entries
                    .iter()
                    .map(|entry| RfValue::group(LIST, entry))
                    .collect();
                let optional =
                    |value: Option<u32>| value.map_or_else(RfValue::default, RfValue::number);
                group(
                    LINK,
                    &[
                        RfValue::number(v.request_id),
                        RfValue::handle(v.program),
                        optional(v.vertex_artifact),
                        optional(v.fragment_artifact),
                        RfValue::group(LIST, &bindings),
                    ],
                );
            }
            Reply::ReadPixelsPlan(p) => {
                group(
                    READ_PLAN,
                    &[
                        RfValue::number(p.source_x),
                        RfValue::number(p.source_y),
                        RfValue::number(p.copy_width),
                        RfValue::number(p.copy_height),
                        RfValue::number(p.destination_offset as f64),
                        RfValue::number(p.destination_stride as f64),
                        RfValue::number(p.required_bytes as f64),
                        RfValue::number(p.target.width),
                        RfValue::number(p.target.height),
                        RfValue::boolean(p.target.is_default),
                    ],
                );
            }
            Reply::Precision(b) => self.send(RfValue {
                tag: PRECISION,
                number: u32::from(b).into(),
                ..RfValue::default()
            }),
            Reply::Target(t) => group(
                LIST,
                &[
                    RfValue::number(t.width),
                    RfValue::number(t.height),
                    RfValue::boolean(t.is_default),
                ],
            ),
            Reply::Unsupported(_) | Reply::Clear(_) | Reply::Draw(_) => return UNSUPPORTED,
        }
        OK
    }
}

#[no_mangle]
pub unsafe extern "C" fn rf_native_invoke(
    context: *mut RfContext,
    operation: RfBytes,
    args: *const RfValue,
    len: usize,
    reply: Option<RfReplyFn>,
    user: *mut c_void,
) -> u32 {
    let (Some(ctx), Some(op), Some(args)) = (
        unsafe { context.as_mut() },
        unsafe { operation.bytes() }.and_then(|bytes| str::from_utf8(bytes).ok()),
        unsafe { view(args, len) },
    ) else {
        return INVALID_ABI;
    };
    let out = Output(reply, user);
    let arg = |n| args.get(n).copied().unwrap_or_default();
    let num = |n: usize| arg(n).number;
    let handle = |n: usize| arg(n).handle;
    let buffer = |n: usize| {
        let h = handle(n);
        if h.kind == 0 {
            None
        } else {
            Some(h.buffer().unwrap_or(BufferHandle {
                context_id: 0,
                slot: h.slot,
                generation: h.generation,
            }))
        }
    };
    let bind_handle = |h: Option<BufferHandle>| h.map_or(Reply::Null, |h| Reply::Handle(h.into()));
    if op == "getError" {
        let status = ctx.barrier(BREAK);
        if status != OK && status != DEVICE_FAILED {
            return status;
        }
        return out.reply(Reply::Number(ctx.core.get_error().into()));
    }
    if op == "isContextLost" {
        return out.reply(Reply::Boolean(ctx.core.is_context_lost()));
    }
    if op == "takeReleases" {
        // Pure bookkeeping. In particular an overflow drain must not break
        // a draw run just because it contained an earlier useProgram.
        let ids = ctx.core.take_artifact_releases();
        if ids.is_empty() {
            return out.reply(Reply::Null);
        }
        let ids: Vec<_> = ids.into_iter().map(RfValue::number).collect();
        out.send(RfValue::group(LIST, &ids));
        return OK;
    }
    if op == "markLost" {
        let was_lost = ctx.core.is_context_lost();
        ctx.barrier(DISCARD);
        ctx.core.mark_lost();
        return out.reply(Reply::Boolean(!was_lost));
    }
    if ctx.core.is_context_lost() && matches!(op, "flush" | "finish") {
        return OK;
    }
    if matches!(op, "drawArrays" | "drawElements") {
        return ctx.draw(op == "drawElements", std::array::from_fn(num));
    }
    // These normalized setters cannot write a sampler or publish a resource
    // operation. The host already owns the preceding V/F row, and the core's
    // fragment version invalidates a V-only repeat when F changes.
    let scalar_uniform = match op {
        "uniform2f" => Some(UniformWidth::Two),
        "uniform3f" => Some(UniformWidth::Three),
        "uniform4f" => Some(UniformWidth::Four),
        _ => None,
    };
    if let (Some(width), [location, values @ ..]) = (scalar_uniform, args) {
        if matches!(location.tag, NULL | HANDLE)
            && values.len() == width as usize
            && values.iter().all(|value| value.tag == NUMBER)
        {
            let location = match location.tag {
                NULL => None,
                _ => match location.handle.object() {
                    Some(handle) => Some(handle),
                    None => return INVALID_ABI,
                },
            };
            let reply = ctx.core.set_uniform_typed(
                location,
                UniformSetter::Float(width),
                false,
                UniformInput::Scalar(std::array::from_fn(|i| {
                    values.get(i).map_or(0.0, |value| value.number)
                })),
            );
            return ctx.publish_reply(reply, out);
        }
    }
    if matches!(op, "texImage2D" | "texSubImage2D") {
        if args.len() != 9 {
            return INVALID_ABI;
        }
        let Some(source) = (unsafe { arg(8).pixel_source() }) else {
            return INVALID_ABI;
        };
        let status = ctx.barrier(BREAK);
        if status != OK {
            return status;
        }
        let reply =
            ctx.core
                .upload_texture(op == "texSubImage2D", std::array::from_fn(num), source);
        return ctx.publish_reply(reply, out);
    }
    let status = if scalar_uniform.is_some() {
        OK
    } else {
        ctx.barrier(match op {
            "flush" => FLUSH,
            "finish" => FINISH,
            _ => BREAK,
        })
    };
    if status != OK {
        return status;
    }
    let reply = match op {
        "flush" | "finish" => Reply::Null,
        "createBuffer" => bind_handle(ctx.core.create_buffer()),
        "bindBuffer" => {
            ctx.core.bind_buffer(num(0) as u32, buffer(1));
            Reply::Null
        }
        "bufferData" => {
            let (target, data, usage) = (num(0) as u32, arg(1), num(2) as u32);
            match data.tag {
                NULL => ctx.core.buffer_data_null(target, usage),
                NUMBER => ctx.core.buffer_data_size(target, data.number, usage),
                BYTES => {
                    let Some(bytes) = (unsafe { view(data.data.cast(), data.len) }) else {
                        return INVALID_ABI;
                    };
                    ctx.core.buffer_data_bytes(target, bytes, usage);
                }
                _ => return INVALID_ABI,
            }
            Reply::Null
        }
        "bufferSubData" => {
            let data = arg(2);
            if data.tag != BYTES {
                return INVALID_ABI;
            }
            let Some(bytes) = (unsafe { view(data.data.cast(), data.len) }) else {
                return INVALID_ABI;
            };
            ctx.core.buffer_sub_data(num(0) as u32, num(1), bytes);
            Reply::Null
        }
        "getBufferParameter" => ctx
            .core
            .get_buffer_parameter(num(0) as u32, num(1) as u32)
            .map_or(Reply::Null, |n| Reply::Number(n as f64)),
        "getBufferBinding" => bind_handle(ctx.core.get_binding(num(0) as u32)),
        "deleteBuffer" => {
            ctx.core.delete_buffer(buffer(0));
            Reply::Null
        }
        "isBuffer" => Reply::Boolean(ctx.core.is_buffer(buffer(0))),
        "inspectBuffer" => {
            if let Some(s) = buffer(0).and_then(|h| ctx.core.inspect_buffer(h)) {
                out.send(RfValue::group(
                    BUFFER_SNAPSHOT,
                    &[
                        RfValue::handle(s.metadata.handle.into()),
                        RfValue::number(s.metadata.byte_length as f64),
                        RfValue::number(s.metadata.usage),
                        RfValue::number(s.metadata.storage_generation as f64),
                        RfValue::number(s.metadata.content_version as f64),
                        RfValue::range(BYTES, &s.data),
                    ],
                ));
                return OK;
            }
            Reply::Null
        }
        "prepareCompileShader" => ctx.core.prepare_compile(handle(0).object()),
        "prepareLinkProgram" => ctx.core.prepare_link(handle(0).object()),
        "supportsCoreExtensions"
        | "supportsSrgbTextures"
        | "supportsFloatTextures"
        | "supportsElementIndexUint"
        | "supportsBlendMinmax"
        | "supportsVertexArrayObjects"
        | "supportsShaderExtensions" => Reply::Boolean(true),
        "supportsFloatLinearTextures" => Reply::Boolean(ctx.float32_filterable),
        "enableFloatLinearTextures" if !ctx.float32_filterable => return UNSUPPORTED,
        "supportsPolygonOffsetClamp" | "supportsDebugShaders" => Reply::Boolean(true),
        "supportsDepthClamp" => Reply::Boolean(ctx.depth_clip_control),
        "enableDepthClamp" if !ctx.depth_clip_control => return UNSUPPORTED,
        op if operation_supported(op) => {
            // The normalized scalar and object calls in the scene need no
            // transport allocation. Variable-width data stays on the cold path.
            let mut stack = [const { Argument::Null }; 13];
            if args.len() <= stack.len() {
                for (arg, value) in stack.iter_mut().zip(args) {
                    let Some(value) = (unsafe { value.argument() }) else {
                        return INVALID_ABI;
                    };
                    *arg = value;
                }
                ctx.core.render_invoke(op, &stack[..args.len()])
            } else {
                let Some(args) = args
                    .iter()
                    .map(|a| unsafe { a.argument() })
                    .collect::<Option<Vec<_>>>()
                else {
                    return INVALID_ABI;
                };
                ctx.core.render_invoke(op, &args)
            }
        }
        _ => return UNSUPPORTED,
    };
    ctx.publish_reply(reply, out)
}

fn operation_supported(op: &str) -> bool {
    matches!(
        op,
        "createShader"
            | "shaderSource"
            | "getShaderSource"
            | "getTranslatedShaderArtifact"
            | "getShaderParameter"
            | "getShaderInfoLog"
            | "getShaderPrecisionFormat"
            | "deleteShader"
            | "isShader"
            | "createProgram"
            | "attachShader"
            | "detachShader"
            | "bindAttribLocation"
            | "getAttachedShaders"
            | "useProgram"
            | "validateProgram"
            | "deleteProgram"
            | "isProgram"
            | "getProgramParameter"
            | "getProgramInfoLog"
            | "getActiveAttrib"
            | "getActiveUniform"
            | "getAttribLocation"
            | "getUniformLocation"
            | "getUniform"
            | "vertexAttribPointer"
            | "enableVertexAttribArray"
            | "disableVertexAttribArray"
            | "getVertexAttrib"
            | "getVertexAttribOffset"
            | "getParameter"
            | "createFramebuffer"
            | "bindFramebuffer"
            | "framebufferTexture2D"
            | "framebufferRenderbuffer"
            | "checkFramebufferStatus"
            | "deleteFramebuffer"
            | "isFramebuffer"
            | "getFramebufferAttachmentParameter"
            | "createRenderbuffer"
            | "bindRenderbuffer"
            | "renderbufferStorage"
            | "deleteRenderbuffer"
            | "isRenderbuffer"
            | "getRenderbufferParameter"
            | "captureTarget"
            | "activeTexture"
            | "createTexture"
            | "deleteTexture"
            | "isTexture"
            | "bindTexture"
            | "texParameteri"
            | "texParameterf"
            | "getTexParameter"
            | "generateMipmap"
            | "compressedTexImage2D"
            | "compressedTexSubImage2D"
            | "copyTexImage2D"
            | "copyTexSubImage2D"
            | "prepareDomTextureUpload"
            | "enableSrgbTextures"
            | "enableFloatTextures"
            | "enableFloatLinearTextures"
            | "enableElementIndexUint"
            | "enableFramebufferMipmaps"
            | "enableBlendMinmax"
            | "enableShaderExtension"
            | "enableVertexArrayObjects"
            | "createVertexArrayOES"
            | "bindVertexArrayOES"
            | "deleteVertexArrayOES"
            | "isVertexArrayOES"
            | "viewport"
            | "scissor"
            | "clear"
            | "clearColor"
            | "clearDepth"
            | "clearStencil"
            | "stencilMask"
            | "stencilMaskSeparate"
            | "stencilFunc"
            | "stencilFuncSeparate"
            | "stencilOp"
            | "stencilOpSeparate"
            | "colorMask"
            | "depthMask"
            | "depthFunc"
            | "depthRange"
            | "enable"
            | "disable"
            | "isEnabled"
            | "blendFunc"
            | "blendFuncSeparate"
            | "blendEquation"
            | "blendEquationSeparate"
            | "blendColor"
            | "cullFace"
            | "frontFace"
            | "polygonOffset"
            | "polygonOffsetClampEXT"
            | "enablePolygonOffsetClamp"
            | "enableDepthClamp"
            | "lineWidth"
            | "sampleCoverage"
            | "hint"
            | "pixelStorei"
            | "prepareReadPixels"
            | "recordContextLossError"
    ) || op.starts_with("uniform")
        || op.starts_with("vertexAttrib")
}

unsafe fn program_layout(layout: &RfLayout) -> Option<ProgramLayout> {
    unsafe fn info(v: &RfVariable) -> Option<ActiveInfo> {
        Some(ActiveInfo {
            name: str::from_utf8(unsafe { v.name.bytes()? }).ok()?.into(),
            ty: v.ty,
            size: v.size,
        })
    }
    let attributes = unsafe { view(layout.attributes, layout.attribute_count)? }
        .iter()
        .map(|v| {
            Some(AttributeInfo {
                active: unsafe { info(v)? },
                location: v.location,
            })
        })
        .collect::<Option<Vec<_>>>()?;
    let offset = |n| (n != u64::MAX).then_some(n as usize);
    let uniforms = unsafe { view(layout.uniforms, layout.uniform_count)? }
        .iter()
        .map(|v| {
            Some(UniformInfo {
                active: unsafe { info(v)? },
                vertex_offset: offset(v.vertex_offset),
                fragment_offset: offset(v.fragment_offset),
                array_stride: v.array_stride as usize,
                matrix_stride: v.matrix_stride as usize,
            })
        })
        .collect::<Option<Vec<_>>>()?;
    let samplers = unsafe { view(layout.samplers, layout.sampler_count)? }
        .iter()
        .map(|value| unsafe { info(value) })
        .collect::<Option<Vec<_>>>()?;
    Some(ProgramLayout {
        attributes,
        uniforms,
        samplers,
        vertex_bytes: layout.vertex_bytes,
        fragment_bytes: layout.fragment_bytes,
    })
}

#[no_mangle]
pub unsafe extern "C" fn rf_native_commit(
    context: *mut RfContext,
    link: u32,
    handle: RfHandle,
    request: u32,
    artifact: u32,
    success: u32,
    log: RfBytes,
    layout: *const RfLayout,
    reply: Option<RfReplyFn>,
    user: *mut c_void,
) -> u32 {
    let (Some(ctx), Some(handle), Some(log)) = (
        unsafe { context.as_mut() },
        handle.object(),
        unsafe { log.bytes() }.and_then(|bytes| str::from_utf8(bytes).ok()),
    ) else {
        return INVALID_ABI;
    };
    let status = ctx.barrier(BREAK);
    if status != OK {
        return status;
    }
    let success = success != 0;
    let committed = if link != 0 {
        let layout = if success {
            let Some(layout) =
                (unsafe { layout.as_ref().and_then(|layout| program_layout(layout)) })
            else {
                return INVALID_ABI;
            };
            layout
        } else {
            ProgramLayout::default()
        };
        ctx.core.commit_link(
            handle,
            request,
            LinkOutcome {
                artifact_id: artifact,
                success,
                log: log.into(),
                layout,
            },
        )
    } else {
        ctx.core.commit_compile(
            handle,
            request,
            CompileOutcome {
                artifact_id: artifact,
                success,
                log: log.into(),
            },
        )
    };
    Output(reply, user).reply(Reply::Boolean(committed))
}

#[cfg(test)]
mod tests;
