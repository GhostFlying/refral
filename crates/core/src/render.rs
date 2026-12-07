use super::*;
use std::cell::Cell;

#[cfg(test)]
mod cube_texture_tests;
#[cfg(test)]
mod dom_texture_tests;
mod framebuffers;
mod raster;
mod readback;
#[cfg(test)]
mod texture_tests;
mod textures;
mod vertex_arrays;
pub use framebuffers::{ColorRenderbufferAttachment, DepthAttachment, TargetSnapshot};
mod uniforms;
pub use raster::{RasterState, StencilFace};
pub use readback::ReadPixelsPlan;
pub use textures::{
    ResourceOperation, SampledTextureSignature, TexelFormat, TextureBinding, TextureCopy,
    TextureImages, TextureParameters, TextureUploadSource, TextureVersion,
};
pub use uniforms::{UniformInput, UniformSetter, UniformWidth};

pub const VERTEX_SHADER: u32 = 0x8b31;
pub const FRAGMENT_SHADER: u32 = 0x8b30;
pub const FLOAT: u32 = 0x1406;
const SRGB: u32 = 0x8c40;
const SRGB_ALPHA: u32 = 0x8c42;
const SRGB8_ALPHA8: u32 = 0x8c43;
const COLOR_ENCODING: u32 = 0x8210;
pub const FLOAT_VEC2: u32 = 0x8b50;
pub const FLOAT_VEC3: u32 = 0x8b51;
pub const FLOAT_VEC4: u32 = 0x8b52;
pub const TRIANGLES: u32 = 4;
const TRIANGLE_FAN: u32 = 6;

fn vertex_component_bytes(ty: u32) -> Option<usize> {
    match ty {
        0x1400 | 0x1401 => Some(1),
        0x1402 | 0x1403 => Some(2),
        FLOAT => Some(4),
        _ => None,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum ObjectKind {
    Buffer = 1,
    Shader = 2,
    Program = 3,
    UniformLocation = 4,
    Texture = 5,
    Renderbuffer = 6,
    Framebuffer = 7,
    VertexArray = 8,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ObjectHandle {
    pub kind: ObjectKind,
    pub context_id: u32,
    pub slot: u32,
    pub generation: u32,
}

impl From<BufferHandle> for ObjectHandle {
    fn from(handle: BufferHandle) -> Self {
        Self {
            kind: ObjectKind::Buffer,
            context_id: handle.context_id,
            slot: handle.slot,
            generation: handle.generation,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum PixelView {
    U8,
    U16,
    F32,
    Other,
}

pub enum Argument {
    Null,
    Number(f64),
    Boolean(bool),
    Handle(ObjectHandle),
    Text(Vec<u16>),
    Floats(Vec<f32>),
    Ints(Vec<i32>),
    Pixels {
        data: Vec<u8>,
        view: PixelView,
    },
    DomPixels {
        data: Vec<u8>,
        view: PixelView,
        converted: bool,
    },
}
impl Argument {
    fn number(&self) -> f64 {
        if let Self::Number(value) = self {
            *value
        } else {
            0.0
        }
    }
    fn handle(&self) -> Option<ObjectHandle> {
        if let Self::Handle(value) = self {
            Some(*value)
        } else {
            None
        }
    }
    fn text(&self) -> &[u16] {
        if let Self::Text(value) = self {
            value
        } else {
            &[]
        }
    }
    fn floats(&self) -> &[f32] {
        if let Self::Floats(value) = self {
            value
        } else {
            &[]
        }
    }
    fn boolean(&self) -> bool {
        matches!(self, Self::Boolean(true))
    }
}

#[derive(Clone, Debug)]
pub struct ActiveInfo {
    pub name: String,
    pub size: u32,
    pub ty: u32,
}
#[derive(Clone, Debug)]
pub struct AttributeInfo {
    pub active: ActiveInfo,
    pub location: u32,
}
#[derive(Clone, Debug)]
pub struct UniformInfo {
    pub active: ActiveInfo,
    pub vertex_offset: Option<usize>,
    pub fragment_offset: Option<usize>,
    pub array_stride: usize,
    pub matrix_stride: usize,
}
#[derive(Clone, Debug, Default)]
pub struct ProgramLayout {
    pub attributes: Vec<AttributeInfo>,
    pub uniforms: Vec<UniformInfo>,
    pub samplers: Vec<ActiveInfo>,
    pub vertex_bytes: usize,
    pub fragment_bytes: usize,
}
pub struct CompileOutcome {
    pub artifact_id: u32,
    pub success: bool,
    pub log: String,
}
pub struct LinkOutcome {
    pub artifact_id: u32,
    pub success: bool,
    pub log: String,
    pub layout: ProgramLayout,
}
pub struct CompileRequest {
    pub request_id: u32,
    pub shader: ObjectHandle,
    pub stage: u32,
    pub source: Vec<u16>,
    pub extensions: u32,
}
pub struct LinkRequest {
    pub request_id: u32,
    pub program: ObjectHandle,
    pub vertex_artifact: Option<u32>,
    pub fragment_artifact: Option<u32>,
    pub bindings: Vec<(String, u32)>,
}
#[derive(Clone, Copy)]
pub struct AttributeDraw {
    pub location: u32,
    pub shader_type: u32,
    pub size: u32,
    pub ty: u32,
    pub normalized: bool,
    pub stride: u32,
    pub offset: usize,
    pub data: Option<BufferMetadata>,
    pub constant: [f32; 4],
}
pub struct DrawSnapshot<U = Vec<u8>> {
    pub artifact_id: u32,
    pub mode: u32,
    pub program: ObjectHandle,
    pub link_generation: u64,
    /// u64::MAX disables reuse for an absent fragment block or an exhausted version.
    pub fragment_uniform_version: u64,
    pub state: RasterState,
    pub target: TargetSnapshot,
    pub attributes: Vec<AttributeDraw>,
    pub vertex_count: u32,
    pub first: u32,
    pub count: u32,
    pub indices: Option<(BufferMetadata, u32, usize)>,
    pub vertex_uniforms: U,
    pub fragment_uniforms: U,
    pub textures: Vec<TextureBinding>,
}
pub struct ClearSnapshot {
    pub state: RasterState,
    pub target: TargetSnapshot,
    pub mask: u32,
    pub color: [f32; 4],
    pub depth: f32,
}
pub enum Reply {
    Null,
    Boolean(bool),
    Number(f64),
    Handle(ObjectHandle),
    Handles(Vec<ObjectHandle>),
    Text(Vec<u16>),
    Floats(Vec<f32>),
    Ints(Vec<i32>),
    Booleans(Vec<bool>),
    Active(ActiveInfo),
    Compile(CompileRequest),
    Link(LinkRequest),
    Draw(DrawSnapshot),
    Clear(ClearSnapshot),
    Precision(bool),
    Target(TargetSnapshot),
    ReadPixelsPlan(ReadPixelsPlan),
    Unsupported(&'static str),
}

struct RenderSlot<T> {
    generation: u32,
    value: Option<T>,
}
struct Shader {
    stage: u32,
    source: Vec<u16>,
    artifact: Option<u32>,
    compiled: bool,
    log: String,
    deleted: bool,
    pending: Option<u32>,
}
struct Executable {
    id: u32,
    layout: ProgramLayout,
    vertex_inputs: Vec<(u32, u32)>,
    values: Vec<Vec<u32>>,
    uniform_writes: Vec<uniforms::UniformWrite>,
    vertex: Vec<u8>,
    fragment: Vec<u8>,
    fragment_uniform_version: u64,
    sampler_units_valid: Cell<Option<bool>>,
    sampler_epoch: u64,
}

impl Executable {
    fn sampled_units(&self) -> impl Iterator<Item = (u32, usize)> + '_ {
        self.layout
            .samplers
            .iter()
            .zip(&self.values[self.layout.uniforms.len()..])
            .flat_map(|(sampler, units)| units.iter().map(move |&unit| (sampler.ty, unit as usize)))
    }
}

struct Program {
    shaders: Vec<ObjectHandle>,
    bindings: Vec<(String, u32)>,
    executable: Option<Executable>,
    linked: bool,
    validated: bool,
    log: String,
    link_generation: u64,
    deleted: bool,
    pending: Option<u32>,
}
struct Location {
    program: ObjectHandle,
    link_generation: u64,
    uniform: usize,
    element: usize,
    fixed_write: Option<uniforms::FixedWrite>,
}
#[derive(Clone, Copy)]
pub(crate) struct VertexAttribute {
    pub(crate) buffer: Option<BufferHandle>,
    enabled: bool,
    size: u32,
    ty: u32,
    normalized: bool,
    stride: u32,
    offset: usize,
}
impl Default for VertexAttribute {
    fn default() -> Self {
        Self {
            buffer: None,
            enabled: false,
            size: 4,
            ty: FLOAT,
            normalized: false,
            stride: 0,
            offset: 0,
        }
    }
}
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct GeometryKey {
    vao: Option<ObjectHandle>,
    program: ObjectHandle,
    link_generation: u64,
    revision: u64,
}

type DrawIndices = Option<(BufferMetadata, u32, usize)>;
pub type DrawGeometryReference = (GeometryKey, DrawIndices);

#[derive(Default)]
struct GeometryPlan {
    key: Option<GeometryKey>,
    has_missing_enabled_buffer: bool,
    has_enabled_active_input: bool,
    attributes: Vec<AttributeDraw>,
    // None until all enabled streams have live storage metadata.
    min_addressable_vertices: Option<usize>,
}

pub struct PlannedDraw {
    pub snapshot: DrawSnapshot<()>,
    pub texture_hit: bool,
    pub geometry_key: GeometryKey,
    pub geometry_hit: bool,
}

struct RepeatDrawProof {
    indexed: bool,
    numbers: [f64; 4],
    program_index: usize,
    fragment_version: u64,
    min_addressable_vertices: Option<usize>,
    vertex_changed: bool,
}

pub struct RepeatedDraw<'a> {
    pub first: u32,
    pub count: u32,
    pub vertex: &'a [u8],
    pub vertex_changed: bool,
}

pub(crate) struct RenderState {
    shaders: Vec<RenderSlot<Shader>>,
    programs: Vec<RenderSlot<Program>>,
    locations: Vec<RenderSlot<Location>>,
    current: Option<ObjectHandle>,
    // The selected handle retains its slot even when deleted or unsuccessfully
    // relinked. Writes still check the executable and the location generation.
    current_program_index: Option<usize>,
    pub(crate) arrays: vertex_arrays::VertexArrays,
    constants: [[f32; 4]; 16],
    geometry_revision: u64,
    geometry: GeometryPlan,
    repeat_draw: Option<RepeatDrawProof>,
    surface: [u32; 2],
    raster: RasterState,
    dither: bool,
    sample_coverage: bool,
    sample_alpha_to_coverage: bool,
    sample_coverage_value: f32,
    sample_coverage_invert: bool,
    requested_line_width: f32,
    element_index_uint: bool,
    blend_minmax: bool,
    polygon_offset_clamp_enabled: bool,
    depth_clamp_enabled: bool,
    framebuffer_mipmaps: bool,
    shader_extensions: u32,
    derivative_hint: u32,
    mipmap_hint: u32,
    texture_unit_limit: usize,
    texture_dimension_limit: u32,
    textures: textures::TextureState,
    framebuffers: framebuffers::FramebufferState,
    context_alpha: bool,
    context_depth: bool,
    context_stencil: bool,
    clear_color: [f32; 4],
    clear_depth: f32,
    next_request: u32,
    releases: Vec<u32>,
    attribute_limit: usize,
}
impl RenderState {
    pub(crate) fn invalidate_repeat_draw(&mut self) {
        self.repeat_draw = None;
    }
    pub(crate) fn invalidate_geometry(&mut self) {
        self.geometry_revision = self.geometry_revision.saturating_add(1);
        self.invalidate_repeat_draw();
        self.geometry.key = None;
    }
}

impl Default for RenderState {
    fn default() -> Self {
        Self {
            shaders: Vec::new(),
            programs: Vec::new(),
            locations: Vec::new(),
            current: None,
            current_program_index: None,
            arrays: vertex_arrays::VertexArrays::default(),
            constants: [[0.0, 0.0, 0.0, 1.0]; 16],
            geometry_revision: 0,
            geometry: GeometryPlan::default(),
            repeat_draw: None,
            surface: [0, 0],
            raster: RasterState::default(),
            dither: true,
            sample_coverage: false,
            sample_alpha_to_coverage: false,
            sample_coverage_value: 1.0,
            sample_coverage_invert: false,
            requested_line_width: 1.0,
            element_index_uint: false,
            blend_minmax: false,
            polygon_offset_clamp_enabled: false,
            depth_clamp_enabled: false,
            framebuffer_mipmaps: false,
            shader_extensions: 0,
            derivative_hint: 0x1100,
            mipmap_hint: 0x1100,
            texture_unit_limit: 8,
            texture_dimension_limit: 4096,
            textures: textures::TextureState::default(),
            framebuffers: framebuffers::FramebufferState::default(),
            context_alpha: true,
            context_depth: true,
            context_stencil: false,
            clear_color: [0.0; 4],
            clear_depth: 1.0,
            next_request: 0,
            releases: Vec::new(),
            attribute_limit: 8,
        }
    }
}

fn insert<T>(
    slots: &mut Vec<RenderSlot<T>>,
    value: T,
    kind: ObjectKind,
    context_id: u32,
) -> Option<ObjectHandle> {
    for (index, slot) in slots.iter_mut().enumerate() {
        if slot.value.is_none() && slot.generation < u32::MAX {
            slot.generation += 1;
            slot.value = Some(value);
            return Some(ObjectHandle {
                kind,
                context_id,
                slot: index as u32 + 1,
                generation: slot.generation,
            });
        }
    }
    if slots.len() >= u32::MAX as usize {
        return None;
    }
    slots.try_reserve(1).ok()?;
    slots.push(RenderSlot {
        generation: 1,
        value: Some(value),
    });
    Some(ObjectHandle {
        kind,
        context_id,
        slot: slots.len() as u32,
        generation: 1,
    })
}
fn slot_index<T>(
    slots: &[RenderSlot<T>],
    handle: ObjectHandle,
    kind: ObjectKind,
    context_id: u32,
) -> Option<usize> {
    if handle.kind != kind || handle.context_id != context_id || handle.slot == 0 {
        return None;
    }
    let index = handle.slot as usize - 1;
    let slot = slots.get(index)?;
    (slot.generation == handle.generation && slot.value.is_some()).then_some(index)
}
fn copy<T: Copy>(data: &[T]) -> Option<Vec<T>> {
    let mut result = Vec::new();
    result.try_reserve_exact(data.len()).ok()?;
    result.extend_from_slice(data);
    Some(result)
}
fn text(value: &str) -> Reply {
    Reply::Text(value.encode_utf16().collect())
}
fn components(ty: u32) -> usize {
    match ty {
        FLOAT_VEC2 | 0x8b53 | 0x8b57 => 2,
        FLOAT_VEC3 | 0x8b54 | 0x8b58 => 3,
        FLOAT_VEC4 | 0x8b55 | 0x8b59 => 4,
        0x8b5a => 4,
        0x8b5b => 9,
        0x8b5c => 16,
        _ => 1,
    }
}
fn base_name(name: &str) -> &str {
    name.strip_suffix("[0]").unwrap_or(name)
}

impl ContextCore {
    pub fn configure_surface(&mut self, width: u32, height: u32) {
        self.render.invalidate_repeat_draw();
        self.render.surface = [width, height];
        self.render.raster.scissor = [
            0,
            0,
            width.min(i32::MAX as u32) as i32,
            height.min(i32::MAX as u32) as i32,
        ];
        self.render.raster.viewport = [
            0,
            0,
            width.min(i32::MAX as u32) as i32,
            height.min(i32::MAX as u32) as i32,
        ];
    }
    pub fn configure_context_attributes(&mut self, alpha: bool, depth: bool, stencil: bool) {
        self.render.invalidate_repeat_draw();
        self.render.context_alpha = alpha;
        self.render.context_depth = depth;
        self.render.context_stencil = stencil;
    }
    pub fn configure_texture_units(&mut self, limit: usize) {
        self.render.invalidate_repeat_draw();
        self.render.texture_unit_limit = limit;
    }
    pub fn configure_texture_dimension(&mut self, limit: u32) {
        self.render.invalidate_repeat_draw();
        self.render.texture_dimension_limit = limit;
    }
    pub fn configure_attribute_limit(&mut self, limit: usize) {
        self.render.invalidate_repeat_draw();
        self.render.attribute_limit = limit.min(16);
        self.render.invalidate_geometry();
    }
    pub fn take_artifact_releases(&mut self) -> Vec<u32> {
        std::mem::take(&mut self.render.releases)
    }
    fn shader_index(&mut self, handle: Option<ObjectHandle>) -> Option<usize> {
        let index = handle.and_then(|handle| {
            slot_index(
                &self.render.shaders,
                handle,
                ObjectKind::Shader,
                self.context_id,
            )
        });
        if index.is_none() {
            let retired =
                handle.is_some_and(|handle| self.deleted_handle(handle, ObjectKind::Shader));
            self.record_error(if retired {
                INVALID_VALUE
            } else {
                INVALID_OPERATION
            });
        }
        index
    }
    fn program_index(&mut self, handle: Option<ObjectHandle>) -> Option<usize> {
        let index = handle.and_then(|handle| {
            slot_index(
                &self.render.programs,
                handle,
                ObjectKind::Program,
                self.context_id,
            )
        });
        if index.is_none() {
            let retired =
                handle.is_some_and(|handle| self.deleted_handle(handle, ObjectKind::Program));
            self.record_error(if retired {
                INVALID_VALUE
            } else {
                INVALID_OPERATION
            });
        }
        index
    }
    fn next_request(&mut self) -> Option<u32> {
        match self.render.next_request.checked_add(1) {
            Some(value) => {
                self.render.next_request = value;
                Some(value)
            }
            None => {
                self.record_error(OUT_OF_MEMORY);
                None
            }
        }
    }
    fn release_shader(&mut self, index: usize) {
        let Some(shader) = self.render.shaders[index].value.as_ref() else {
            return;
        };
        if !shader.deleted {
            return;
        }
        let handle = ObjectHandle {
            kind: ObjectKind::Shader,
            context_id: self.context_id,
            slot: index as u32 + 1,
            generation: self.render.shaders[index].generation,
        };
        if self.render.programs.iter().any(|slot| {
            slot.value
                .as_ref()
                .is_some_and(|program| program.shaders.contains(&handle))
        }) {
            return;
        }
        if let Some(shader) = self.render.shaders[index].value.take() {
            if let Some(id) = shader.artifact {
                self.render.releases.push(id);
            }
        }
    }
    fn release_program(&mut self, index: usize) {
        let handle = ObjectHandle {
            kind: ObjectKind::Program,
            context_id: self.context_id,
            slot: index as u32 + 1,
            generation: self.render.programs[index].generation,
        };
        let Some(program) = self.render.programs[index].value.as_ref() else {
            return;
        };
        if !program.deleted || self.render.current == Some(handle) {
            return;
        }
        if let Some(program) = self.render.programs[index].value.take() {
            if let Some(executable) = program.executable {
                self.render.releases.push(executable.id);
            }
            for shader in program.shaders {
                if let Some(index) = slot_index(
                    &self.render.shaders,
                    shader,
                    ObjectKind::Shader,
                    self.context_id,
                ) {
                    self.release_shader(index);
                }
            }
        }
        self.invalidate_locations(handle);
    }
    fn invalidate_locations(&mut self, program: ObjectHandle) {
        for slot in &mut self.render.locations {
            if slot
                .value
                .as_ref()
                .is_some_and(|location| location.program == program)
            {
                slot.value = None;
            }
        }
    }
    pub fn prepare_compile(&mut self, handle: Option<ObjectHandle>) -> Reply {
        self.render.invalidate_repeat_draw();
        if self.lost {
            return Reply::Null;
        }
        let Some(index) = self.shader_index(handle) else {
            return Reply::Null;
        };
        let Some(request_id) = self.next_request() else {
            return Reply::Null;
        };
        let shader = self.render.shaders[index].value.as_mut().unwrap();
        let Some(source) = copy(&shader.source) else {
            self.record_error(OUT_OF_MEMORY);
            return Reply::Null;
        };
        shader.pending = Some(request_id);
        Reply::Compile(CompileRequest {
            request_id,
            shader: handle.unwrap(),
            stage: shader.stage,
            source,
            extensions: self.render.shader_extensions,
        })
    }
    pub fn commit_compile(
        &mut self,
        handle: ObjectHandle,
        request_id: u32,
        outcome: CompileOutcome,
    ) -> bool {
        self.render.invalidate_repeat_draw();
        if self.lost {
            return false;
        }
        let Some(index) = slot_index(
            &self.render.shaders,
            handle,
            ObjectKind::Shader,
            self.context_id,
        ) else {
            return false;
        };
        let shader = self.render.shaders[index].value.as_mut().unwrap();
        if shader.pending != Some(request_id) {
            return false;
        }
        shader.pending = None;
        if let Some(id) = shader.artifact.replace(outcome.artifact_id) {
            self.render.releases.push(id);
        }
        shader.compiled = outcome.success;
        shader.log = outcome.log;
        true
    }
    pub fn prepare_link(&mut self, handle: Option<ObjectHandle>) -> Reply {
        self.render.invalidate_repeat_draw();
        if self.lost {
            return Reply::Null;
        }
        let Some(index) = self.program_index(handle) else {
            return Reply::Null;
        };
        let Some(request_id) = self.next_request() else {
            return Reply::Null;
        };
        self.render.invalidate_geometry();
        let program = self.render.programs[index].value.as_mut().unwrap();
        if program.link_generation == MAX_SAFE_VERSION {
            self.record_error(OUT_OF_MEMORY);
            return Reply::Null;
        }
        program.link_generation += 1;
        program.pending = Some(request_id);
        program.linked = false;
        program.validated = false;
        let mut vertex_artifact = None;
        let mut fragment_artifact = None;
        for handle in &program.shaders {
            let Some(index) = slot_index(
                &self.render.shaders,
                *handle,
                ObjectKind::Shader,
                self.context_id,
            ) else {
                continue;
            };
            let shader = self.render.shaders[index].value.as_ref().unwrap();
            if shader.stage == VERTEX_SHADER {
                vertex_artifact = shader.artifact;
            } else {
                fragment_artifact = shader.artifact;
            }
        }
        let bindings = program.bindings.clone();
        self.invalidate_locations(handle.unwrap());
        Reply::Link(LinkRequest {
            request_id,
            program: handle.unwrap(),
            vertex_artifact,
            fragment_artifact,
            bindings,
        })
    }
    pub fn commit_link(
        &mut self,
        handle: ObjectHandle,
        request_id: u32,
        outcome: LinkOutcome,
    ) -> bool {
        self.render.invalidate_repeat_draw();
        if self.lost {
            return false;
        }
        let Some(index) = slot_index(
            &self.render.programs,
            handle,
            ObjectKind::Program,
            self.context_id,
        ) else {
            return false;
        };
        if self.render.programs[index].value.as_ref().unwrap().pending != Some(request_id) {
            return false;
        }
        let executable = if outcome.success {
            match self.make_executable(outcome.artifact_id, outcome.layout) {
                Some(value) => Some(value),
                None => return false,
            }
        } else {
            None
        };
        let program = self.render.programs[index].value.as_mut().unwrap();
        program.pending = None;
        program.linked = outcome.success;
        program.log = outcome.log;
        if let Some(old) = program.executable.take() {
            self.render.releases.push(old.id);
        }
        program.executable = executable;
        true
    }
    fn make_executable(&mut self, id: u32, layout: ProgramLayout) -> Option<Executable> {
        if id == 0
            || layout.vertex_bytes as u64 > self.max_buffer_bytes
            || layout.fragment_bytes as u64 > self.max_buffer_bytes
        {
            self.record_error(INVALID_OPERATION);
            return None;
        }
        let mut vertex_inputs = Vec::new();
        if vertex_inputs
            .try_reserve_exact(self.render.attribute_limit)
            .is_err()
        {
            self.record_error(OUT_OF_MEMORY);
            return None;
        }
        let mut occupied = 0u32;
        for attribute in &layout.attributes {
            let (columns, column_type) = match attribute.active.ty {
                0x8b5a => (2, FLOAT_VEC2),
                0x8b5b => (3, FLOAT_VEC3),
                0x8b5c => (4, FLOAT_VEC4),
                ty @ (FLOAT | FLOAT_VEC2 | FLOAT_VEC3 | FLOAT_VEC4) => (1, ty),
                _ => {
                    self.record_error(INVALID_OPERATION);
                    return None;
                }
            };
            let start = attribute.location;
            let limit = self.render.attribute_limit as u32;
            if start >= limit || columns > limit - start {
                self.record_error(INVALID_OPERATION);
                return None;
            }
            for location in start..start + columns {
                let bit = 1 << location;
                if occupied & bit != 0 {
                    self.record_error(INVALID_OPERATION);
                    return None;
                }
                occupied |= bit;
                vertex_inputs.push((location, column_type));
            }
        }
        let mut values = Vec::new();
        let mut uniform_writes = Vec::new();
        let slots = layout.uniforms.len() + layout.samplers.len();
        if values.try_reserve_exact(slots).is_err()
            || uniform_writes.try_reserve_exact(slots).is_err()
        {
            self.record_error(OUT_OF_MEMORY);
            return None;
        }
        for uniform in &layout.uniforms {
            let count = components(uniform.active.ty).checked_mul(uniform.active.size as usize)?;
            let Some(write) =
                uniforms::UniformWrite::new(uniform, layout.vertex_bytes, layout.fragment_bytes)
            else {
                self.record_error(INVALID_OPERATION);
                return None;
            };
            let mut data = Vec::new();
            if !write.float_in_stage() {
                if data.try_reserve_exact(count).is_err() {
                    self.record_error(OUT_OF_MEMORY);
                    return None;
                }
                data.resize(count, 0);
            }
            uniform_writes.push(write);
            values.push(data);
        }
        for sampler in &layout.samplers {
            uniform_writes.push(uniforms::UniformWrite::sampler(sampler));
            let mut data = Vec::new();
            if data.try_reserve_exact(sampler.size as usize).is_err() {
                self.record_error(OUT_OF_MEMORY);
                return None;
            }
            data.resize(sampler.size as usize, 0);
            values.push(data);
        }
        let Some(vertex) = zeroed(layout.vertex_bytes.max(16)) else {
            self.record_error(OUT_OF_MEMORY);
            return None;
        };
        let Some(fragment) = zeroed(layout.fragment_bytes.max(16)) else {
            self.record_error(OUT_OF_MEMORY);
            return None;
        };
        let fragment_uniform_version = if layout.fragment_bytes == 0 {
            u64::MAX
        } else {
            0
        };
        Some(Executable {
            id,
            layout,
            vertex_inputs,
            values,
            uniform_writes,
            vertex,
            fragment,
            fragment_uniform_version,
            sampler_units_valid: Cell::new(None),
            sampler_epoch: 0,
        })
    }
    fn valid_name(&mut self, units: &[u16], query: bool) -> Option<String> {
        if units.len() > 256 {
            self.record_error(INVALID_VALUE);
            return None;
        }
        // ESSL 1.00 section 3.1 excludes six printable ASCII symbols and DEL.
        if !units
            .iter()
            .all(|&unit| matches!(unit, 9..=13 | 32..=126) && !b"\"'$@\\`".contains(&(unit as u8)))
        {
            self.record_error(INVALID_VALUE);
            return None;
        }
        let name = String::from_utf16(units).ok()?;
        if name.starts_with("gl_") || name.starts_with("webgl_") || name.starts_with("_webgl_") {
            if !query {
                self.record_error(INVALID_OPERATION);
            }
            return None;
        }
        Some(name)
    }
    pub fn render_invoke(&mut self, operation: &str, args: &[Argument]) -> Reply {
        self.render.invalidate_repeat_draw();
        // WEBGL_lose_context may generate INVALID_OPERATION even on a lost context.
        if operation == "recordContextLossError" {
            self.enqueue_error(INVALID_OPERATION);
            return Reply::Null;
        }
        let arg = |index: usize| args.get(index).unwrap_or(&Argument::Null);
        if self.lost {
            return match operation {
                "isEnabled" | "isShader" | "isProgram" | "isTexture" | "isFramebuffer"
                | "isRenderbuffer" | "isVertexArrayOES" => Reply::Boolean(false),
                "checkFramebufferStatus" => Reply::Number(0x8cdd as f64),
                "getAttribLocation" => Reply::Number(-1.0),
                "getVertexAttribOffset" => Reply::Number(0.0),
                _ => Reply::Null,
            };
        }
        if let Some(reply) = self.vertex_array_invoke(operation, args) {
            return reply;
        }
        if let Some(reply) = self.readback_invoke(operation, args) {
            return reply;
        }
        if let Some(reply) = self.raster_invoke(operation, args) {
            return reply;
        }
        if let Some(reply) = self.texture_invoke(operation, args) {
            return reply;
        }
        if let Some(reply) = self.framebuffer_invoke(operation, args) {
            return reply;
        }
        match operation {
            "setSurfaceSize" => {
                self.render.surface = [arg(0).number() as u32, arg(1).number() as u32];
            }
            "createShader" => {
                let stage = arg(0).number() as u32;
                if !matches!(stage, VERTEX_SHADER | FRAGMENT_SHADER) {
                    self.record_error(INVALID_ENUM);
                    return Reply::Null;
                }
                let shader = Shader {
                    stage,
                    source: Vec::new(),
                    artifact: None,
                    compiled: false,
                    log: String::new(),
                    deleted: false,
                    pending: None,
                };
                return match insert(
                    &mut self.render.shaders,
                    shader,
                    ObjectKind::Shader,
                    self.context_id,
                ) {
                    Some(handle) => Reply::Handle(handle),
                    None => {
                        self.record_error(OUT_OF_MEMORY);
                        Reply::Null
                    }
                };
            }
            "createProgram" => {
                let program = Program {
                    shaders: Vec::new(),
                    bindings: Vec::new(),
                    executable: None,
                    linked: false,
                    validated: false,
                    log: String::new(),
                    link_generation: 0,
                    deleted: false,
                    pending: None,
                };
                return match insert(
                    &mut self.render.programs,
                    program,
                    ObjectKind::Program,
                    self.context_id,
                ) {
                    Some(handle) => Reply::Handle(handle),
                    None => {
                        self.record_error(OUT_OF_MEMORY);
                        Reply::Null
                    }
                };
            }
            "isShader" => {
                return Reply::Boolean(
                    arg(0)
                        .handle()
                        .and_then(|handle| {
                            slot_index(
                                &self.render.shaders,
                                handle,
                                ObjectKind::Shader,
                                self.context_id,
                            )
                        })
                        .is_some(),
                )
            }
            "isProgram" => {
                return Reply::Boolean(
                    arg(0)
                        .handle()
                        .and_then(|handle| {
                            slot_index(
                                &self.render.programs,
                                handle,
                                ObjectKind::Program,
                                self.context_id,
                            )
                        })
                        .is_some(),
                )
            }
            "deleteShader" => {
                if arg(0).handle().is_none() {
                    return Reply::Null;
                }
                if self.deleted_handle(arg(0).handle().unwrap(), ObjectKind::Shader) {
                    return Reply::Null;
                }
                if let Some(index) = self.shader_index(arg(0).handle()) {
                    self.render.shaders[index].value.as_mut().unwrap().deleted = true;
                    self.release_shader(index);
                }
            }
            "deleteProgram" => {
                if arg(0).handle().is_none() {
                    return Reply::Null;
                }
                if self.deleted_handle(arg(0).handle().unwrap(), ObjectKind::Program) {
                    return Reply::Null;
                }
                if let Some(index) = self.program_index(arg(0).handle()) {
                    self.render.programs[index].value.as_mut().unwrap().deleted = true;
                    self.release_program(index);
                }
            }
            "shaderSource" => {
                if let Some(index) = self.shader_index(arg(0).handle()) {
                    if let Some(source) = copy(arg(1).text()) {
                        let shader = self.render.shaders[index].value.as_mut().unwrap();
                        shader.source = source;
                        shader.pending = None;
                    } else {
                        self.record_error(OUT_OF_MEMORY);
                    }
                }
            }
            "getShaderSource"
            | "getShaderInfoLog"
            | "getShaderParameter"
            | "getTranslatedShaderArtifact" => {
                let Some(index) = self.shader_index(arg(0).handle()) else {
                    return Reply::Null;
                };
                let shader = self.render.shaders[index].value.as_ref().unwrap();
                return match operation {
                    "getShaderSource" => Reply::Text(copy(&shader.source).unwrap_or_default()),
                    "getShaderInfoLog" => text(&shader.log),
                    "getTranslatedShaderArtifact" => {
                        if shader.compiled {
                            shader
                                .artifact
                                .map_or(Reply::Null, |id| Reply::Number(id.into()))
                        } else {
                            Reply::Null
                        }
                    }
                    _ => match arg(1).number() as u32 {
                        0x8b80 => Reply::Boolean(shader.deleted),
                        0x8b81 => Reply::Boolean(shader.compiled),
                        0x8b4f => Reply::Number(shader.stage as f64),
                        _ => {
                            self.record_error(INVALID_ENUM);
                            Reply::Null
                        }
                    },
                };
            }
            "attachShader" | "detachShader" => {
                let Some(program_index) = self.program_index(arg(0).handle()) else {
                    return Reply::Null;
                };
                let Some(shader_index) = self.shader_index(arg(1).handle()) else {
                    return Reply::Null;
                };
                let handle = arg(1).handle().unwrap();
                let stage = self.render.shaders[shader_index]
                    .value
                    .as_ref()
                    .unwrap()
                    .stage;
                let program = self.render.programs[program_index].value.as_mut().unwrap();
                let found = program.shaders.iter().position(|shader| *shader == handle);
                if operation == "detachShader" {
                    if let Some(index) = found {
                        program.shaders.remove(index);
                        program.pending = None;
                        self.release_shader(shader_index);
                    } else {
                        self.record_error(INVALID_OPERATION);
                    }
                } else {
                    let duplicate = program.shaders.iter().any(|handle| {
                        slot_index(
                            &self.render.shaders,
                            *handle,
                            ObjectKind::Shader,
                            self.context_id,
                        )
                        .is_some_and(|index| {
                            self.render.shaders[index].value.as_ref().unwrap().stage == stage
                        })
                    });
                    if duplicate {
                        self.record_error(INVALID_OPERATION);
                    } else if program.shaders.try_reserve(1).is_err() {
                        self.record_error(OUT_OF_MEMORY);
                    } else {
                        program.shaders.push(handle);
                        program.pending = None;
                    }
                }
            }
            "getAttachedShaders" => {
                if let Some(index) = self.program_index(arg(0).handle()) {
                    return Reply::Handles(
                        self.render.programs[index]
                            .value
                            .as_ref()
                            .unwrap()
                            .shaders
                            .clone(),
                    );
                }
            }
            "bindAttribLocation" => {
                let Some(index) = self.program_index(arg(0).handle()) else {
                    return Reply::Null;
                };
                if arg(1).number() < 0.0 || arg(1).number() >= self.render.attribute_limit as f64 {
                    self.record_error(INVALID_VALUE);
                    return Reply::Null;
                }
                let Some(name) = self.valid_name(arg(2).text(), false) else {
                    return Reply::Null;
                };
                let program = self.render.programs[index].value.as_mut().unwrap();
                program.pending = None;
                if let Some(binding) = program
                    .bindings
                    .iter_mut()
                    .find(|binding| binding.0 == name)
                {
                    binding.1 = arg(1).number() as u32;
                } else if program.bindings.try_reserve(1).is_err() {
                    self.record_error(OUT_OF_MEMORY);
                } else {
                    program.bindings.push((name, arg(1).number() as u32));
                }
            }
            "useProgram" => {
                let handle = arg(0).handle();
                let index = if let Some(handle) = handle {
                    let Some(index) = slot_index(
                        &self.render.programs,
                        handle,
                        ObjectKind::Program,
                        self.context_id,
                    ) else {
                        self.record_error(INVALID_OPERATION);
                        return Reply::Null;
                    };
                    let program = self.render.programs[index].value.as_ref().unwrap();
                    if program.deleted || !program.linked {
                        self.record_error(INVALID_OPERATION);
                        return Reply::Null;
                    }
                    Some(index)
                } else {
                    None
                };
                let previous = self.render.current;
                self.render.current = handle;
                self.render.current_program_index = index;
                if previous != self.render.current {
                    self.render.invalidate_geometry();
                }
                if let Some(previous) = previous {
                    if self.render.current != Some(previous) {
                        if let Some(index) = slot_index(
                            &self.render.programs,
                            previous,
                            ObjectKind::Program,
                            self.context_id,
                        ) {
                            self.release_program(index);
                        }
                    }
                }
            }
            "getProgramInfoLog" | "getProgramParameter" | "validateProgram" => {
                let Some(index) = self.program_index(arg(0).handle()) else {
                    return Reply::Null;
                };
                if operation == "validateProgram" {
                    let program = self.render.programs[index].value.as_ref().unwrap();
                    let valid = program.linked
                        && program
                            .executable
                            .as_ref()
                            .is_some_and(|executable| self.sampler_units_valid(executable));
                    let program = self.render.programs[index].value.as_mut().unwrap();
                    program.validated = valid;
                    program.log = if valid {
                        String::new()
                    } else {
                        "Program sampler bindings are invalid.".to_owned()
                    };
                    return Reply::Null;
                }
                let program = self.render.programs[index].value.as_mut().unwrap();
                if operation == "getProgramInfoLog" {
                    return text(&program.log);
                }
                return match arg(1).number() as u32 {
                    0x8b80 => Reply::Boolean(program.deleted),
                    0x8b82 => Reply::Boolean(program.linked),
                    0x8b83 => Reply::Boolean(program.validated),
                    0x8b85 => Reply::Number(program.shaders.len() as f64),
                    0x8b89 => Reply::Number(
                        program
                            .executable
                            .as_ref()
                            .map_or(0, |executable| executable.layout.attributes.len())
                            as f64,
                    ),
                    0x8b86 => Reply::Number(program.executable.as_ref().map_or(0, |executable| {
                        executable.layout.uniforms.len() + executable.layout.samplers.len()
                    }) as f64),
                    _ => {
                        self.record_error(INVALID_ENUM);
                        Reply::Null
                    }
                };
            }
            "getActiveAttrib" | "getActiveUniform" | "getAttribLocation" | "getUniformLocation" => {
                return self.reflect(operation, args)
            }
            "getUniform" => return self.get_uniform(arg(0).handle(), arg(1).handle()),
            "getShaderPrecisionFormat" => {
                if !matches!(arg(0).number() as u32, VERTEX_SHADER | FRAGMENT_SHADER) {
                    self.record_error(INVALID_ENUM);
                    return Reply::Null;
                }
                return match arg(1).number() as u32 {
                    0x8df0..=0x8df2 => Reply::Precision(true),
                    0x8df3..=0x8df5 => Reply::Precision(false),
                    _ => {
                        self.record_error(INVALID_ENUM);
                        Reply::Null
                    }
                };
            }
            "getParameter" => {
                if let Some(reply) = self.raster_query(arg(0).number() as u32) {
                    return reply;
                }
                if let Some(reply) = self.texture_query(arg(0).number() as u32) {
                    return reply;
                }
                if let Some(reply) = self.framebuffer_query(arg(0).number() as u32) {
                    return reply;
                }
                return match arg(0).number() as u32 {
                    0x8b8d => self.render.current.map_or(Reply::Null, Reply::Handle),
                    0x0ba2 => Reply::Floats(
                        self.render
                            .raster
                            .viewport
                            .map(|value| value as f32)
                            .to_vec(),
                    ),
                    0x0c22 => Reply::Floats(self.render.clear_color.to_vec()),
                    0x0b73 => Reply::Number(self.render.clear_depth as f64),
                    _ => {
                        self.record_error(INVALID_ENUM);
                        Reply::Null
                    }
                };
            }
            "enableVertexAttribArray" | "disableVertexAttribArray" => {
                if (arg(0).number() as usize) < self.render.attribute_limit {
                    self.render.arrays.current_mut().attributes[arg(0).number() as usize].enabled =
                        operation == "enableVertexAttribArray";
                    self.render.invalidate_geometry();
                } else {
                    self.record_error(INVALID_VALUE);
                }
            }
            "vertexAttribPointer" => return self.vertex_pointer(args),
            "getVertexAttrib" | "getVertexAttribOffset" => {
                return self.get_attribute(operation, args)
            }
            "clear" => {
                let mask = arg(0).number() as u32;
                if mask & !(0x4000 | 0x100 | 0x400) != 0 {
                    self.record_error(INVALID_VALUE);
                    return Reply::Null;
                }
                let Some(target) = self.target_snapshot(true) else {
                    return Reply::Null;
                };
                if mask == 0 || target.width == 0 || target.height == 0 {
                    return Reply::Null;
                }
                if mask & 0x4000 != 0 && !self.prepare_color_write(&target) {
                    return Reply::Null;
                }
                let snapshot = ClearSnapshot {
                    state: self.render.raster,
                    target,
                    mask,
                    color: self.render.clear_color,
                    depth: self.render.clear_depth,
                };
                if mask & 0x4000 != 0 {
                    self.finish_color_write(&target);
                }
                return Reply::Clear(snapshot);
            }
            "enableElementIndexUint" => self.render.element_index_uint = true,
            "enableBlendMinmax" => self.render.blend_minmax = true,
            "enableShaderExtension" => self.render.shader_extensions |= arg(0).number() as u32 & 7,
            "enableFramebufferMipmaps" => self.render.framebuffer_mipmaps = true,
            "drawArrays" | "drawElements" => {
                return self.draw_snapshot(operation == "drawElements", args)
            }
            "flush" => {}
            _ if operation.starts_with("uniform") => return self.set_uniform(operation, args),
            _ if operation.starts_with("vertexAttrib") => self.constant_attribute(operation, args),
            _ => return Reply::Unsupported("operation outside Rust drawing profile"),
        }
        Reply::Null
    }
    fn deleted_handle(&self, handle: ObjectHandle, kind: ObjectKind) -> bool {
        if handle.kind != kind
            || handle.context_id != self.context_id
            || handle.slot == 0
            || handle.generation == 0
        {
            return false;
        }
        let generation = match kind {
            ObjectKind::Shader => self
                .render
                .shaders
                .get(handle.slot as usize - 1)
                .map(|slot| (slot.generation, slot.value.is_none())),
            ObjectKind::Program => self
                .render
                .programs
                .get(handle.slot as usize - 1)
                .map(|slot| (slot.generation, slot.value.is_none())),
            _ => None,
        };
        generation.is_some_and(|(generation, empty)| {
            handle.generation < generation || handle.generation == generation && empty
        })
    }
    fn reflect(&mut self, operation: &str, args: &[Argument]) -> Reply {
        let Some(index) = self.program_index(args.first().and_then(Argument::handle)) else {
            return if operation == "getAttribLocation" {
                Reply::Number(-1.0)
            } else {
                Reply::Null
            };
        };
        if !self.render.programs[index].value.as_ref().unwrap().linked {
            self.record_error(INVALID_OPERATION);
            return if operation == "getAttribLocation" {
                Reply::Number(-1.0)
            } else {
                Reply::Null
            };
        }
        let name = if operation.ends_with("Location") {
            let Some(name) = self.valid_name(args.get(1).map_or(&[], Argument::text), true) else {
                return if operation == "getAttribLocation" {
                    Reply::Number(-1.0)
                } else {
                    Reply::Null
                };
            };
            name
        } else {
            String::new()
        };
        let program = self.render.programs[index].value.as_ref().unwrap();
        let executable = program.executable.as_ref().unwrap();
        match operation {
            "getAttribLocation" => Reply::Number(
                executable
                    .layout
                    .attributes
                    .iter()
                    .find(|attribute| attribute.active.name == name)
                    .map_or(-1.0, |attribute| attribute.location as f64),
            ),
            "getActiveAttrib" | "getActiveUniform" => {
                let index = args.get(1).map_or(0.0, Argument::number) as usize;
                let active = if operation == "getActiveAttrib" {
                    executable
                        .layout
                        .attributes
                        .get(index)
                        .map(|attribute| &attribute.active)
                } else if index < executable.layout.uniforms.len() {
                    executable
                        .layout
                        .uniforms
                        .get(index)
                        .map(|uniform| &uniform.active)
                } else {
                    executable
                        .layout
                        .samplers
                        .get(index - executable.layout.uniforms.len())
                };
                if let Some(active) = active {
                    let mut active = active.clone();
                    if active.size > 1
                        || operation == "getActiveUniform"
                            && executable
                                .layout
                                .uniforms
                                .get(index)
                                .is_some_and(|uniform| uniform.array_stride > 0)
                    {
                        active.name = format!("{}[0]", base_name(&active.name));
                    }
                    Reply::Active(active)
                } else {
                    self.record_error(INVALID_VALUE);
                    Reply::Null
                }
            }
            _ => {
                if name.starts_with("gl_") {
                    return Reply::Null;
                }
                let (base, element) = if let Some((base, suffix)) = name
                    .strip_suffix(']')
                    .and_then(|name| name.rsplit_once('['))
                {
                    let Ok(index) = suffix.parse::<usize>() else {
                        return Reply::Null;
                    };
                    (base, index)
                } else {
                    (name.as_str(), 0)
                };
                let uniform = executable
                    .layout
                    .uniforms
                    .iter()
                    .position(|uniform| {
                        base_name(&uniform.active.name) == base
                            && element < uniform.active.size as usize
                    })
                    .or_else(|| {
                        executable
                            .layout
                            .samplers
                            .iter()
                            .position(|sampler| {
                                base_name(&sampler.name) == base && element < sampler.size as usize
                            })
                            .map(|index| index + executable.layout.uniforms.len())
                    });
                let Some(uniform) = uniform else {
                    return Reply::Null;
                };
                let location = Location {
                    program: args[0].handle().unwrap(),
                    link_generation: program.link_generation,
                    uniform,
                    element,
                    fixed_write: executable.uniform_writes[uniform].fixed(element),
                };
                for (index, slot) in self.render.locations.iter().enumerate() {
                    if slot.value.as_ref().is_some_and(|old| {
                        old.program == location.program
                            && old.link_generation == location.link_generation
                            && old.uniform == uniform
                            && old.element == element
                    }) {
                        return Reply::Handle(ObjectHandle {
                            kind: ObjectKind::UniformLocation,
                            context_id: self.context_id,
                            slot: index as u32 + 1,
                            generation: slot.generation,
                        });
                    }
                }
                match insert(
                    &mut self.render.locations,
                    location,
                    ObjectKind::UniformLocation,
                    self.context_id,
                ) {
                    Some(handle) => Reply::Handle(handle),
                    None => {
                        self.record_error(OUT_OF_MEMORY);
                        Reply::Null
                    }
                }
            }
        }
    }
    fn location(
        &mut self,
        handle: Option<ObjectHandle>,
        expected: Option<ObjectHandle>,
    ) -> Option<(usize, usize, usize)> {
        let Some(location) = handle
            .and_then(|handle| {
                slot_index(
                    &self.render.locations,
                    handle,
                    ObjectKind::UniformLocation,
                    self.context_id,
                )
            })
            .and_then(|index| self.render.locations[index].value.as_ref())
        else {
            self.record_error(INVALID_OPERATION);
            return None;
        };
        let Some(program_index) = slot_index(
            &self.render.programs,
            location.program,
            ObjectKind::Program,
            self.context_id,
        ) else {
            self.record_error(INVALID_OPERATION);
            return None;
        };
        let program = self.render.programs[program_index].value.as_ref().unwrap();
        if expected != Some(location.program)
            || !program.linked
            || program.link_generation != location.link_generation
        {
            self.record_error(INVALID_OPERATION);
            return None;
        }
        Some((program_index, location.uniform, location.element))
    }
    fn vertex_pointer(&mut self, args: &[Argument]) -> Reply {
        let number = |index: usize| args.get(index).map_or(0.0, Argument::number);
        let index = number(0) as usize;
        let size = number(1);
        let ty = number(2) as u32;
        let stride = number(4);
        let offset = number(5);
        if index >= self.render.attribute_limit
            || !(1.0..=4.0).contains(&size)
            || !(0.0..=255.0).contains(&stride)
            || offset < 0.0
        {
            self.record_error(INVALID_VALUE);
            return Reply::Null;
        }
        let Some(component_bytes) = vertex_component_bytes(ty) else {
            self.record_error(INVALID_ENUM);
            return Reply::Null;
        };
        if stride % component_bytes as f64 != 0.0
            || offset % component_bytes as f64 != 0.0
            || self.array_binding.is_none() && offset != 0.0
        {
            self.record_error(INVALID_OPERATION);
            return Reply::Null;
        }
        let attribute = &mut self.render.arrays.current_mut().attributes[index];
        let previous = std::mem::replace(&mut attribute.buffer, self.array_binding);
        attribute.size = size as u32;
        attribute.ty = ty;
        attribute.normalized = args.get(3).is_some_and(Argument::boolean);
        attribute.stride = stride as u32;
        attribute.offset = offset as usize;
        self.replace_vertex_reference(previous, self.array_binding);
        self.render.invalidate_geometry();
        Reply::Null
    }
    fn constant_attribute(&mut self, operation: &str, args: &[Argument]) {
        let index = args.first().map_or(0.0, Argument::number) as usize;
        let Some(width) = operation
            .strip_prefix("vertexAttrib")
            .and_then(|suffix| suffix.chars().next())
            .and_then(|value| value.to_digit(10))
        else {
            return;
        };
        if index >= self.render.attribute_limit {
            self.record_error(INVALID_VALUE);
            return;
        }
        if operation.ends_with('v')
            && args.get(1).map_or(&[] as &[f32], Argument::floats).len() < width as usize
        {
            self.record_error(INVALID_VALUE);
            return;
        }
        let mut values = [0.0, 0.0, 0.0, 1.0];
        for (index, value) in values.iter_mut().enumerate().take(width.min(4) as usize) {
            *value = if operation.ends_with('v') {
                args.get(1)
                    .map_or(&[] as &[f32], Argument::floats)
                    .get(index)
                    .copied()
                    .unwrap_or(0.0)
            } else {
                args.get(index + 1).map_or(0.0, Argument::number) as f32
            };
        }
        self.render.constants[index] = values;
        self.render.invalidate_geometry();
    }
    fn get_attribute(&mut self, operation: &str, args: &[Argument]) -> Reply {
        let index = args.first().map_or(0.0, Argument::number) as usize;
        let Some(attribute) = self
            .render
            .arrays
            .current()
            .attributes
            .get(index)
            .filter(|_| index < self.render.attribute_limit)
        else {
            self.record_error(INVALID_VALUE);
            return Reply::Null;
        };
        let parameter = args.get(1).map_or(0.0, Argument::number) as u32;
        if operation == "getVertexAttribOffset" {
            if parameter == 0x8645 {
                return Reply::Number(attribute.offset as f64);
            }
            self.record_error(INVALID_ENUM);
            return Reply::Number(0.0);
        }
        match parameter {
            0x8622 => Reply::Boolean(attribute.enabled),
            0x8623 => Reply::Number(attribute.size as f64),
            0x8625 => Reply::Number(attribute.ty as f64),
            0x886a => Reply::Boolean(attribute.normalized),
            0x8624 => Reply::Number(attribute.stride as f64),
            0x889f => attribute
                .buffer
                .map_or(Reply::Null, |handle| Reply::Handle(handle.into())),
            0x8626 => Reply::Floats(self.render.constants[index].to_vec()),
            _ => {
                self.record_error(INVALID_ENUM);
                Reply::Null
            }
        }
    }
    fn draw_snapshot(&mut self, indexed: bool, args: &[Argument]) -> Reply {
        let numbers = std::array::from_fn(|index| args.get(index).map_or(0.0, Argument::number));
        let Some(PlannedDraw { snapshot: plan, .. }) =
            self.plan_draw(indexed, numbers, None, None, &mut Vec::new())
        else {
            return Reply::Null;
        };
        let (vertex, fragment) = self.draw_uniforms(&plan);
        let Some(vertex_uniforms) = copy_bytes(vertex) else {
            self.record_error(OUT_OF_MEMORY);
            return Reply::Null;
        };
        let Some(fragment_uniforms) = copy_bytes(fragment) else {
            self.record_error(OUT_OF_MEMORY);
            return Reply::Null;
        };
        if !self.prepare_color_write(&plan.target) {
            return Reply::Null;
        }
        self.finish_color_write(&plan.target);
        Reply::Draw(DrawSnapshot {
            artifact_id: plan.artifact_id,
            mode: plan.mode,
            program: plan.program,
            link_generation: plan.link_generation,
            fragment_uniform_version: plan.fragment_uniform_version,
            state: plan.state,
            target: plan.target,
            attributes: plan.attributes,
            vertex_count: plan.vertex_count,
            first: plan.first,
            count: plan.count,
            indices: plan.indices,
            vertex_uniforms,
            fragment_uniforms,
            textures: plan.textures,
        })
    }

    fn draw_executable(&self, snapshot: &DrawSnapshot<()>) -> &Executable {
        // The transport consumes this plan synchronously before the next GL command.
        let program = self.render.programs[snapshot.program.slot as usize - 1]
            .value
            .as_ref()
            .unwrap();
        debug_assert_eq!(program.link_generation, snapshot.link_generation);
        program.executable.as_ref().unwrap()
    }

    pub fn draw_uniforms(&self, snapshot: &DrawSnapshot<()>) -> (&[u8], &[u8]) {
        let executable = self.draw_executable(snapshot);
        (&executable.vertex, &executable.fragment)
    }

    /// Empty stages still occupy 16 zero bytes in RDF8. The run feature
    /// needs real vertex data and a non-saturated or inactive fragment block.
    pub fn draw_run_uniforms(&self, snapshot: &DrawSnapshot<()>) -> (&[u8], &[u8], bool) {
        let executable = self.draw_executable(snapshot);
        let eligible = executable.layout.vertex_bytes != 0
            && (executable.layout.fragment_bytes == 0
                || executable.fragment_uniform_version != u64::MAX);
        (&executable.vertex, &executable.fragment, eligible)
    }

    /// Arm only from a successfully published default-target template.
    /// Non-uniform mutations invalidate the proof. A fragment write changes
    /// its version, and a vertex write marks the row dirty for the executor.
    pub fn arm_repeat_draw(
        &mut self,
        indexed: bool,
        numbers: [f64; 4],
        snapshot: &DrawSnapshot<()>,
    ) {
        self.render.invalidate_repeat_draw();
        if self.draw_reply_depth == 0
            || !snapshot.target.is_default
            || snapshot.count == 0
            || self.render.geometry_revision == u64::MAX
            || self.render.current != Some(snapshot.program)
            || if indexed {
                !Self::canonical_run_numbers(true, numbers)
            } else {
                Self::array_repeat_end(numbers).is_none()
            }
        {
            return;
        }
        self.render.repeat_draw = Some(RepeatDrawProof {
            indexed,
            numbers,
            program_index: self.render.current_program_index.unwrap(),
            fragment_version: snapshot.fragment_uniform_version,
            min_addressable_vertices: self.render.geometry.min_addressable_vertices,
            vertex_changed: false,
        });
    }

    pub fn canonical_run_numbers(indexed: bool, numbers: [f64; 4]) -> bool {
        numbers[0] == f64::from(TRIANGLES)
            && numbers[1..3]
                .iter()
                .all(|n| *n >= 0.0 && *n <= i32::MAX as f64 && n.fract() == 0.0)
            && (!indexed
                || numbers[3] >= 0.0
                    && numbers[3] <= MAX_SAFE_VERSION as f64
                    && numbers[3].fract() == 0.0)
    }

    pub fn repeated_draw_vertex(&self, indexed: bool, numbers: [f64; 4]) -> Option<&[u8]> {
        // Wasm draw-run replies encode identical geometry, including the
        // original operands. Never append a varying range to such a run.
        self.repeat_draw(indexed, numbers, false)
            .map(|draw| draw.vertex)
    }

    fn array_repeat_end(numbers: [f64; 4]) -> Option<usize> {
        let [_, first, count, _] = numbers;
        (first >= 0.0
            && count > 0.0
            && first.fract() == 0.0
            && count.fract() == 0.0
            && count <= i32::MAX as f64
            && first + count <= i32::MAX as f64 + 1.0)
            .then(|| first as usize + count as usize)
    }

    pub fn repeated_draw_range(
        &self,
        indexed: bool,
        numbers: [f64; 4],
    ) -> Option<RepeatedDraw<'_>> {
        self.repeat_draw(indexed, numbers, true)
    }

    fn repeat_draw(
        &self,
        indexed: bool,
        numbers: [f64; 4],
        varying_arrays: bool,
    ) -> Option<RepeatedDraw<'_>> {
        let proof = self.render.repeat_draw.as_ref()?;
        if proof.indexed != indexed
            || (if !varying_arrays || indexed {
                proof.numbers != numbers
            } else {
                proof.numbers[0] != numbers[0]
                    || Self::array_repeat_end(numbers)? > proof.min_addressable_vertices?
            })
        {
            return None;
        }
        let executable = self
            .render
            .programs
            .get(proof.program_index)?
            .value
            .as_ref()?
            .executable
            .as_ref()?;
        if proof.fragment_version != executable.fragment_uniform_version
            || proof.fragment_version == u64::MAX && executable.layout.fragment_bytes != 0
        {
            return None;
        }
        Some(RepeatedDraw {
            first: if indexed { 0 } else { numbers[1] as u32 },
            count: numbers[if indexed { 1 } else { 2 }] as u32,
            vertex: &executable.vertex,
            vertex_changed: proof.vertex_changed,
        })
    }

    pub fn accept_repeated_draw(&mut self) {
        if let Some(proof) = &mut self.render.repeat_draw {
            proof.vertex_changed = false;
        }
    }

    /// Validate in the same order as the owned snapshot path. The transport may
    /// borrow the uniforms and reuse the supplied scratch until its next command.
    /// Reference hits identify groups already encoded by this drain.
    pub fn plan_draw(
        &mut self,
        indexed: bool,
        numbers: [f64; 4],
        previous: Option<(&SampledTextureSignature, &[TextureBinding])>,
        previous_geometry: Option<DrawGeometryReference>,
        attributes: &mut Vec<AttributeDraw>,
    ) -> Option<PlannedDraw> {
        self.render.invalidate_repeat_draw();
        if self.is_context_lost() {
            return None;
        }
        let number = |index: usize| numbers[index];
        let mode = number(0) as u32;
        if mode > TRIANGLE_FAN {
            self.record_error(INVALID_ENUM);
            return None;
        }
        let first = if indexed { 0.0 } else { number(1) };
        let count = number(if indexed { 1 } else { 2 });
        if first < 0.0 || count < 0.0 {
            self.record_error(INVALID_VALUE);
            return None;
        }
        let index_format = if indexed {
            let ty = number(2) as u32;
            let bytes = match ty {
                0x1401 => 1,
                0x1403 => 2,
                0x1405 if self.render.element_index_uint => 4,
                _ => {
                    self.record_error(INVALID_ENUM);
                    return None;
                }
            };
            let offset = number(3);
            if offset < 0.0 {
                self.record_error(INVALID_VALUE);
                return None;
            }
            if offset % bytes as f64 != 0.0 || self.render.arrays.current().element.is_none() {
                self.record_error(INVALID_OPERATION);
                return None;
            }
            Some((ty, bytes, offset as usize))
        } else {
            None
        };
        let Some(program_index) = self.render.current_program_index else {
            self.record_error(INVALID_OPERATION);
            return None;
        };
        let program = self.render.programs[program_index].value.as_ref().unwrap();
        if !program.linked {
            self.record_error(INVALID_OPERATION);
            return None;
        }
        let program_handle = self.render.current.unwrap();
        let geometry_key = GeometryKey {
            vao: self.render.arrays.bound(),
            program: program_handle,
            link_generation: program.link_generation,
            revision: self.render.geometry_revision,
        };
        if self.render.geometry.key != Some(geometry_key) {
            let array = self.render.arrays.current();
            self.render.geometry.key = Some(geometry_key);
            self.render.geometry.min_addressable_vertices = None;
            self.render.geometry.has_missing_enabled_buffer = array.attributes
                [..self.render.attribute_limit]
                .iter()
                .any(|attribute| attribute.enabled && attribute.buffer.is_none());
            self.render.geometry.has_enabled_active_input = program
                .executable
                .as_ref()
                .unwrap()
                .vertex_inputs
                .iter()
                .any(|(location, _)| array.attributes[*location as usize].enabled);
        }
        if self.render.geometry.has_missing_enabled_buffer {
            self.record_error(INVALID_OPERATION);
            return None;
        }
        let target = self.target_snapshot(true)?;
        if self.render.raster.stencil_test
            && self.target_has_stencil(&target)
            && !self.render.raster.stencil_parameters_match()
        {
            self.record_error(INVALID_OPERATION);
            return None;
        }
        let mut indices = None;
        let mut vertex_count = (first as usize).saturating_add(count as usize);
        if let Some((ty, bytes, offset)) = index_format.filter(|_| count != 0.0) {
            let index = self.bound_index(ELEMENT_ARRAY_BUFFER)?;
            let buffer = self.slots[index].buffer.as_mut().unwrap();
            let Some(end) = (count as usize)
                .checked_mul(bytes)
                .and_then(|length| offset.checked_add(length))
            else {
                self.record_error(INVALID_OPERATION);
                return None;
            };
            if end > buffer.data.len() {
                self.record_error(INVALID_OPERATION);
                return None;
            }
            let no_array_inputs = ty == 0x1405 && !self.render.geometry.has_enabled_active_input;
            if !no_array_inputs {
                let Some(vertices) = buffer.indexed_vertex_count(offset..end, bytes) else {
                    self.record_error(INVALID_OPERATION);
                    return None;
                };
                vertex_count = vertices;
                let handle = self.render.arrays.current().element.unwrap();
                indices = Some((buffer.metadata(handle), ty, offset));
            }
        }
        let program = self.render.programs[program_index].value.as_ref().unwrap();
        let executable = program.executable.as_ref().unwrap();
        if !self.sampler_units_valid(executable) {
            self.record_error(INVALID_OPERATION);
            return None;
        }
        let reused = previous.filter(|(signature, textures)| {
            !textures.is_empty()
                && self.matches_texture_signature(
                    signature,
                    program_handle,
                    program.link_generation,
                    executable,
                )
        });
        let textures = if reused.is_some() {
            Vec::new()
        } else {
            let Some(textures) = self.sampled_textures(executable) else {
                self.record_error(OUT_OF_MEMORY);
                return None;
            };
            textures
        };
        if let Some(color) = target.color {
            // Even on a signature hit, validate against this draw's attachment.
            // The cached images describe the exact reachable levels (all faces for cube).
            let sampled = reused.map_or(textures.as_slice(), |(_, bindings)| bindings);
            if sampled.iter().any(|binding| binding.images.samples(color)) {
                self.record_error(INVALID_OPERATION);
                return None;
            }
        }
        // The highest addressed array vertex must fit GLint. Do not apply
        // the nonempty range rule to a zero-count draw.
        if !indexed && count > 0.0 && vertex_count > i32::MAX as usize + 1 {
            self.record_error(INVALID_OPERATION);
            return None;
        }
        // Only skip the attribute walk here, after stencil, index, sampler and
        // feedback validation. The original range calculation tests at least
        // one element, including noncanonical numeric inputs.
        let proved = count > 0.0
            && self
                .render
                .geometry
                .min_addressable_vertices
                .is_some_and(|limit| vertex_count.max(1) <= limit);
        let geometry_hit = proved
            && self.render.geometry_revision != u64::MAX
            && previous_geometry == Some((geometry_key, indices));
        if proved {
            attributes.clear();
            if !geometry_hit {
                let cached = &self.render.geometry.attributes;
                if attributes.try_reserve_exact(cached.len()).is_err() {
                    self.record_error(OUT_OF_MEMORY);
                    return None;
                }
                attributes.extend_from_slice(cached);
            }
        } else {
            attributes.clear();
            if attributes
                .try_reserve_exact(executable.vertex_inputs.len())
                .is_err()
            {
                self.record_error(OUT_OF_MEMORY);
                return None;
            }
            let mut min_addressable_vertices = usize::MAX;
            for &(location, shader_type) in &executable.vertex_inputs {
                let attribute = &self.render.arrays.current().attributes[location as usize];
                let data = if attribute.enabled {
                    let Some(handle) = attribute.buffer else {
                        self.record_error(INVALID_OPERATION);
                        return None;
                    };
                    let Some(index) = self.storage_index(handle) else {
                        self.record_error(INVALID_OPERATION);
                        return None;
                    };
                    let buffer = self.slots[index].buffer.as_ref().unwrap();
                    let element_bytes =
                        attribute.size as usize * vertex_component_bytes(attribute.ty).unwrap();
                    let stride = if attribute.stride == 0 {
                        element_bytes
                    } else {
                        attribute.stride as usize
                    };
                    let required = if count == 0.0 {
                        Some(0)
                    } else {
                        vertex_count
                            .saturating_sub(1)
                            .checked_mul(stride)
                            .and_then(|value| value.checked_add(attribute.offset))
                            .and_then(|value| value.checked_add(element_bytes))
                    };
                    if required.is_none_or(|required| required > buffer.data.len()) {
                        self.record_error(INVALID_OPERATION);
                        return None;
                    }
                    let addressable = buffer
                        .data
                        .len()
                        .checked_sub(attribute.offset)
                        .and_then(|length| length.checked_sub(element_bytes))
                        .map_or(0, |remaining| 1 + remaining / stride);
                    min_addressable_vertices = min_addressable_vertices.min(addressable);
                    Some(buffer.metadata(handle))
                } else {
                    None
                };
                attributes.push(AttributeDraw {
                    location,
                    shader_type,
                    size: attribute.size,
                    ty: attribute.ty,
                    normalized: attribute.normalized,
                    stride: attribute.stride,
                    offset: attribute.offset,
                    data,
                    constant: self.render.constants[location as usize],
                });
            }
            if count > 0.0 {
                let cached = &mut self.render.geometry.attributes;
                cached.clear();
                // Caching is optional. The original scratch reservation above
                // remains the only allocation required for a valid draw.
                if cached.try_reserve_exact(attributes.len()).is_ok() {
                    cached.extend_from_slice(attributes);
                    self.render.geometry.min_addressable_vertices = Some(min_addressable_vertices);
                } else {
                    self.render.geometry.min_addressable_vertices = None;
                }
            }
        }
        if count == 0.0
            || target.width == 0
            || target.height == 0
            || mode >= TRIANGLES && self.render.raster.cull && self.render.raster.cull_face == 0x408
        {
            return None;
        }
        let snapshot = DrawSnapshot {
            artifact_id: executable.id,
            mode,
            program: program_handle,
            link_generation: program.link_generation,
            fragment_uniform_version: executable.fragment_uniform_version,
            state: self.render.raster,
            target,
            attributes: std::mem::take(attributes),
            vertex_count: vertex_count as u32,
            first: first as u32,
            count: count as u32,
            indices,
            vertex_uniforms: (),
            fragment_uniforms: (),
            textures,
        };
        Some(PlannedDraw {
            snapshot,
            texture_hit: reused.is_some(),
            geometry_key,
            geometry_hit,
        })
    }
}

fn zeroed(length: usize) -> Option<Vec<u8>> {
    let mut bytes = Vec::new();
    bytes.try_reserve_exact(length).ok()?;
    bytes.resize(length, 0);
    Some(bytes)
}
