use std::ffi::c_void;

pub const OK: u32 = 0;
pub const UNSUPPORTED: u32 = 1;
pub const DEVICE_FAILED: u32 = 2;
pub const INVALID_ABI: u32 = 3;
pub const ALLOCATION_FAILED: u32 = 4;

pub const NULL: u32 = 0;
pub const NUMBER: u32 = 1;
pub const BOOL: u32 = 2;
pub const HANDLE: u32 = 3;
pub const UTF16: u32 = 4;
pub const UTF8: u32 = 5;
pub const F32: u32 = 6;
pub const I32: u32 = 7;
pub const BYTES: u32 = 8;
pub const LIST: u32 = 9;
pub const ACTIVE: u32 = 10;
pub const COMPILE: u32 = 11;
pub const LINK: u32 = 12;
pub const READ_PLAN: u32 = 13;
pub const BOOL_LIST: u32 = 14;
pub const PRECISION: u32 = 15;
pub const BUFFER_SNAPSHOT: u32 = 16;
pub const PIXELS: u32 = 17;
pub const PIXEL_DOM: u32 = 4;
pub const PIXEL_DOM_CONVERTED: u32 = 8;

pub const DEFINE_TEXTURE: u32 = 0;
pub const UPDATE_TEXTURE: u32 = 1;
pub const GENERATE_TEXTURE_MIP: u32 = 2;
pub const COPY_TEXTURE: u32 = 3;
pub const WRITE_TEXTURE: u32 = 4;
pub const RETIRE_TEXTURE: u32 = 5;
pub const RETIRE_RENDERBUFFER: u32 = 6;
pub const UNORM8: u32 = 0;
pub const FLOAT32: u32 = 1;
pub const SRGB8: u32 = 2;

pub const BREAK: u32 = 0;
pub const FLUSH: u32 = 1;
pub const FINISH: u32 = 2;
pub const DISCARD: u32 = 3;
pub const RESIZE: u32 = 4;

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct RfBytes {
    pub data: *const u8,
    pub len: usize,
}
impl From<&[u8]> for RfBytes {
    fn from(s: &[u8]) -> Self {
        Self {
            data: s.as_ptr(),
            len: s.len(),
        }
    }
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct RfHandle {
    pub kind: u32,
    pub context_id: u32,
    pub slot: u32,
    pub generation: u32,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct RfValue {
    pub tag: u32,
    pub aux: u32,
    pub number: f64,
    pub handle: RfHandle,
    pub data: *const c_void,
    pub len: usize,
}
pub type RfReplyFn = unsafe extern "C" fn(*mut c_void, *const RfValue);

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct RfBuffer {
    pub handle: RfHandle,
    pub storage_generation: u64,
    pub content_version: u64,
    pub bytes: RfBytes,
}
#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct RfAttribute {
    pub buffer: RfBuffer,
    pub offset: usize,
    pub location: u32,
    pub shader_type: u32,
    pub size: u32,
    pub ty: u32,
    pub normalized: u32,
    pub stride: u32,
    pub constant: [f32; 4],
}
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RfStencilFace {
    pub func: u32,
    pub reference: i32,
    pub compare_mask: u32,
    pub write_mask: u32,
    pub fail: u32,
    pub depth_fail: u32,
    pub pass: u32,
}
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RfRaster {
    pub viewport: [i32; 4],
    pub scissor: [i32; 4],
    pub flags: u32,
    pub color_mask: u32,
    pub depth_func: u32,
    pub cull_face: u32,
    pub front_face: u32,
    pub depth_range: [f32; 2],
    pub blend_color: [f32; 4],
    pub blend_src_rgb: u32,
    pub blend_dst_rgb: u32,
    pub blend_src_alpha: u32,
    pub blend_dst_alpha: u32,
    pub blend_equation_rgb: u32,
    pub blend_equation_alpha: u32,
    pub polygon_offset_factor: f32,
    pub polygon_offset_units: f32,
    pub polygon_offset_clamp: f32,
    pub stencil_front: RfStencilFace,
    pub stencil_back: RfStencilFace,
}
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct RfTarget {
    pub width: u32,
    pub height: u32,
    pub is_default: u32,
    pub has_depth: u32,
    pub opaque: u32,
    pub has_stencil: u32,
    pub color: RfTextureVersion,
    pub color_renderbuffer: RfRenderbufferAttachment,
    pub depth_stencil: RfRenderbufferAttachment,
}
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct RfRenderbufferAttachment {
    pub renderbuffer: RfHandle,
    pub storage_generation: u64,
    pub format: u32,
}
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct RfTextureVersion {
    pub texture: RfHandle,
    pub storage_generation: u64,
    pub content_version: u64,
    pub image_target: u32,
    pub level: u32,
}
#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct RfSampledTexture {
    pub images: *const RfTextureVersion,
    pub image_count: usize,
    pub cube: u32,
    pub levels: u32,
    pub min_filter: u32,
    pub mag_filter: u32,
    pub wrap_s: u32,
    pub wrap_t: u32,
}
#[repr(C)]
#[derive(Default)]
pub struct RfResourceOp {
    pub kind: u32,
    pub texel_format: u32,
    pub version: RfTextureVersion,
    pub previous: RfTextureVersion,
    pub source: RfTarget,
    pub source_x: i32,
    pub source_y: i32,
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
    pub texture_width: u32,
    pub texture_height: u32,
    pub format: u32,
    pub ty: u32,
    pub data: RfBytes,
}
#[repr(C)]
pub struct RfDrawPlan {
    pub raster: RfRaster,
    pub target: RfTarget,
    pub program: RfHandle,
    pub link_generation: u64,
    pub fragment_version: u64,
    pub artifact: u32,
    pub mode: u32,
    pub first: u32,
    pub count: u32,
    pub vertex_count: u32,
    pub index_type: u32,
    pub index_offset: usize,
    pub index: RfBuffer,
    pub attributes: *const RfAttribute,
    pub attribute_count: usize,
    pub vertex: RfBytes,
    pub fragment: RfBytes,
    pub sampled: *const RfSampledTexture,
    pub sampled_count: usize,
    pub sampled_previous: u32,
    pub fragment_adjacent: u32,
    pub geometry_adjacent: u32,
}
#[repr(C)]
pub struct RfRepeatDraw {
    pub first: u32,
    pub count: u32,
    pub vertex: RfBytes,
    pub vertex_changed: u32,
}
#[repr(C)]
pub struct RfClearPlan {
    pub raster: RfRaster,
    pub target: RfTarget,
    pub mask: u32,
    pub color: [f32; 4],
    pub depth: f32,
    pub stencil: u32,
}
#[repr(C)]
pub struct RfReadPlan {
    pub target: RfTarget,
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
    pub destination_offset: u64,
    pub destination_stride: u64,
    pub required_bytes: u64,
}
#[repr(C)]
#[derive(Default)]
pub struct RfVariable {
    pub name: RfBytes,
    pub ty: u32,
    pub size: u32,
    pub location: u32,
    pub vertex_offset: u64,
    pub fragment_offset: u64,
    pub array_stride: u64,
    pub matrix_stride: u64,
}
#[repr(C)]
pub struct RfLayout {
    pub attributes: *const RfVariable,
    pub uniforms: *const RfVariable,
    pub attribute_count: usize,
    pub uniform_count: usize,
    pub vertex_bytes: usize,
    pub fragment_bytes: usize,
    pub samplers: *const RfVariable,
    pub sampler_count: usize,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct RfExecutorV1 {
    pub abi_version: u32,
    pub struct_bytes: u32,
    pub host: *mut c_void,
    pub accept_draw: Option<unsafe extern "C" fn(*mut c_void, *const RfDrawPlan) -> u32>,
    pub accept_repeat: Option<unsafe extern "C" fn(*mut c_void, *const RfRepeatDraw) -> u32>,
    pub accept_clear: Option<unsafe extern "C" fn(*mut c_void, *const RfClearPlan) -> u32>,
    pub barrier: Option<unsafe extern "C" fn(*mut c_void, u32) -> u32>,
    pub read: Option<unsafe extern "C" fn(*mut c_void, *const RfReadPlan, *mut u8, usize) -> u32>,
    pub publish_resource: Option<unsafe extern "C" fn(*mut c_void, *const RfResourceOp) -> u32>,
}

#[repr(C)]
pub struct RfContextOptions {
    pub context_id: u32,
    pub width: u32,
    pub height: u32,
    pub alpha: u32,
    pub depth: u32,
    pub attribute_limit: u32,
    pub texture_dimension: u32,
    pub float32_filterable: u32,
    pub buffer_limit: u64,
    pub stencil: u32,
    pub depth_clip_control: u32,
}

#[cfg(target_pointer_width = "64")]
const _: () = {
    assert!(std::mem::size_of::<RfContextOptions>() == 48);
    assert!(std::mem::size_of::<RfTarget>() == 128);
    assert!(std::mem::size_of::<RfTextureVersion>() == 40);
    assert!(std::mem::size_of::<RfSampledTexture>() == 40);
    assert!(std::mem::offset_of!(RfResourceOp, data) == 256);
};
