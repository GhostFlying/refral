use super::*;

fn matrix_dimension(ty: u32) -> usize {
    match ty {
        0x8b5a => 2,
        0x8b5b => 3,
        0x8b5c => 4,
        _ => 0,
    }
}
fn is_boolean(ty: u32) -> bool {
    matches!(ty, 0x8b56..=0x8b59)
}
fn is_integer(ty: u32) -> bool {
    matches!(ty, 0x1404 | 0x8b53..=0x8b55)
}
#[derive(Clone, Copy, PartialEq, Eq)]
enum ScalarKind {
    Float,
    Int,
    Bool,
    Sampler,
}

pub(super) struct UniformWrite {
    kind: ScalarKind,
    width: u8,
    dimension: u8,
    array: bool,
    size: usize,
    stride: usize,
    matrix_stride: usize,
    vertex: Option<usize>,
    fragment: Option<usize>,
}

#[derive(Clone, Copy)]
pub(super) struct FixedWrite {
    width: u8,
    query: usize,
    vertex: Option<usize>,
    fragment: Option<usize>,
}

#[inline]
fn quiet_float(bits: u32) -> u32 {
    if bits & 0x7fff_ffff > 0x7f80_0000 {
        bits | 0x0040_0000
    } else {
        bits
    }
}

impl UniformWrite {
    pub(super) fn float_in_stage(&self) -> bool {
        self.kind == ScalarKind::Float && (self.vertex.is_some() || self.fragment.is_some())
    }

    fn component_offset(&self, component: usize) -> usize {
        let dimension = usize::from(self.dimension);
        if dimension == 0 {
            component * 4
        } else {
            component / dimension * self.matrix_stride + component % dimension * 4
        }
    }

    pub(super) fn fixed(&self, element: usize) -> Option<FixedWrite> {
        (self.kind == ScalarKind::Float
            && self.dimension == 0
            && matches!(self.width, 1 | 3)
            && element < self.size)
            .then(|| FixedWrite {
                width: self.width,
                query: element * usize::from(self.width),
                vertex: self.vertex.map(|start| start + (element * self.stride)),
                fragment: self.fragment.map(|start| start + (element * self.stride)),
            })
    }

    pub(super) fn new(
        uniform: &UniformInfo,
        vertex_bytes: usize,
        fragment_bytes: usize,
    ) -> Option<Self> {
        let size = uniform.active.size as usize;
        if size == 0 {
            return None;
        }
        let ty = uniform.active.ty;
        let width = components(ty);
        let dimension = matrix_dimension(ty);
        let matrix_stride = uniform.matrix_stride.max(dimension * 4);
        let span = if dimension == 0 {
            width * 4
        } else {
            (dimension - 1)
                .checked_mul(matrix_stride)?
                .checked_add(dimension * 4)?
        };
        let stride = uniform.array_stride.max(span);
        if !stride.is_multiple_of(4) || !uniform.matrix_stride.is_multiple_of(4) {
            return None;
        }
        for (start, length) in [
            (uniform.vertex_offset, vertex_bytes),
            (uniform.fragment_offset, fragment_bytes),
        ] {
            if let Some(start) = start {
                let end = (size - 1)
                    .checked_mul(stride)?
                    .checked_add(start)?
                    .checked_add(span)?;
                if start % 4 != 0 || end > length {
                    return None;
                }
            }
        }
        Some(Self {
            kind: if is_boolean(ty) {
                ScalarKind::Bool
            } else if is_integer(ty) {
                ScalarKind::Int
            } else {
                ScalarKind::Float
            },
            width: width as u8,
            dimension: dimension as u8,
            array: uniform.active.name.ends_with("[0]") || uniform.array_stride != 0,
            size,
            stride,
            matrix_stride,
            vertex: uniform.vertex_offset,
            fragment: uniform.fragment_offset,
        })
    }

    pub(super) fn sampler(sampler: &ActiveInfo) -> Self {
        Self {
            kind: ScalarKind::Sampler,
            width: 1,
            dimension: 0,
            array: sampler.name.ends_with("[0]"),
            size: sampler.size as usize,
            stride: 0,
            matrix_stride: 0,
            vertex: None,
            fragment: None,
        }
    }
}

#[inline]
fn write_stages<const N: usize>(
    write: &UniformWrite,
    vertex: &mut [u8],
    fragment: &mut [u8],
    element: usize,
    bytes: [u8; N],
) {
    if let Some(start) = write.vertex {
        let offset = start + element * write.stride;
        vertex[offset..offset + N].copy_from_slice(&bytes);
    }
    if let Some(start) = write.fragment {
        let offset = start + element * write.stride;
        fragment[offset..offset + N].copy_from_slice(&bytes);
    }
}

#[inline]
fn pack_float_words<const N: usize>(word: impl Fn(usize) -> u32) -> [u8; N] {
    let mut packed = [0; N];
    for (index, bytes) in packed.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        *bytes = word(index).to_le_bytes();
    }
    packed
}

fn float_words(
    executable: &Executable,
    uniform: usize,
    element: usize,
) -> impl Iterator<Item = u32> + '_ {
    let write = &executable.uniform_writes[uniform];
    let width = usize::from(write.width);
    let source = write
        .vertex
        .map(|offset| (offset, &executable.vertex))
        .or_else(|| write.fragment.map(|offset| (offset, &executable.fragment)));
    (0..width).map(move |component| {
        if let Some((start, bytes)) = source {
            let at = start + element * write.stride + write.component_offset(component);
            u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap())
        } else {
            executable.values[uniform][element * width + component]
        }
    })
}

#[derive(Clone, Copy)]
pub enum UniformWidth {
    One = 1,
    Two,
    Three,
    Four,
}

#[derive(Clone, Copy)]
pub enum UniformSetter {
    Float(UniformWidth),
    Int(UniformWidth),
    FloatList(UniformWidth),
    IntList(UniformWidth),
    Matrix2,
    Matrix3,
    Matrix4,
}

/// ListWords borrows the batch's exact little-endian input without assuming alignment.
pub enum UniformInput<'a> {
    Scalar([f64; 4]),
    Floats(&'a [f32]),
    Ints(&'a [i32]),
    ListWords(&'a [[u8; 4]]),
}

struct Setter {
    width: usize,
    dimension: usize,
    integer: bool,
    vector: bool,
}

impl UniformSetter {
    fn shape(self) -> Setter {
        let (width, dimension, integer, vector) = match self {
            Self::Float(width) => (width as usize, 0, false, false),
            Self::Int(width) => (width as usize, 0, true, false),
            Self::FloatList(width) => (width as usize, 0, false, true),
            Self::IntList(width) => (width as usize, 0, true, true),
            Self::Matrix2 => (4, 2, false, true),
            Self::Matrix3 => (9, 3, false, true),
            Self::Matrix4 => (16, 4, false, true),
        };
        Setter {
            width,
            dimension,
            integer,
            vector,
        }
    }
}

fn setter(operation: &str) -> Option<UniformSetter> {
    use UniformSetter::*;
    if let Some(suffix) = operation.strip_prefix("uniformMatrix") {
        return Some(match suffix {
            "2fv" => Matrix2,
            "3fv" => Matrix3,
            "4fv" => Matrix4,
            _ => return None,
        });
    }
    let suffix = operation.strip_prefix("uniform")?;
    let width = match suffix.as_bytes().first()? {
        b'1' => UniformWidth::One,
        b'2' => UniformWidth::Two,
        b'3' => UniformWidth::Three,
        b'4' => UniformWidth::Four,
        _ => return None,
    };
    Some(match suffix.get(1..)? {
        "f" => Float(width),
        "i" => Int(width),
        "fv" => FloatList(width),
        "iv" => IntList(width),
        _ => return None,
    })
}

impl ContextCore {
    pub(super) fn get_uniform(
        &mut self,
        program: Option<ObjectHandle>,
        location: Option<ObjectHandle>,
    ) -> Reply {
        if self.program_index(program).is_none() {
            return Reply::Null;
        }
        let Some((index, uniform, element)) = self.location(location, program) else {
            return Reply::Null;
        };
        let executable = self.render.programs[index]
            .value
            .as_ref()
            .unwrap()
            .executable
            .as_ref()
            .unwrap();
        let ty = executable
            .layout
            .uniforms
            .get(uniform)
            .map_or(0x8b5e, |uniform| uniform.active.ty);
        let width = components(ty);
        if executable.uniform_writes[uniform].kind == ScalarKind::Float {
            let mut values = float_words(executable, uniform, element).map(f32::from_bits);
            return if width == 1 {
                Reply::Number(values.next().unwrap() as f64)
            } else {
                Reply::Floats(values.collect())
            };
        }
        let words = &executable.values[uniform][element * width..(element + 1) * width];
        if is_boolean(ty) {
            return if width == 1 {
                Reply::Boolean(words[0] != 0)
            } else {
                Reply::Booleans(words.iter().map(|word| *word != 0).collect())
            };
        }
        if width == 1 {
            Reply::Number(words[0] as i32 as f64)
        } else {
            Reply::Ints(words.iter().map(|word| *word as i32).collect())
        }
    }

    pub fn set_uniform(&mut self, operation: &str, args: &[Argument]) -> Reply {
        let Some(location) = self.uniform_write_location(args.first().and_then(Argument::handle))
        else {
            return Reply::Null;
        };
        let Some(setter) = setter(operation) else {
            return Reply::Unsupported("unknown uniform setter");
        };
        let setter = setter.shape();
        let transpose = setter.dimension != 0 && args.get(1).is_some_and(Argument::boolean);
        let input = if setter.vector {
            match args.get(if setter.dimension == 0 { 1 } else { 2 }) {
                Some(Argument::Floats(values)) => UniformInput::Floats(values),
                Some(Argument::Ints(values)) => UniformInput::Ints(values),
                _ => UniformInput::Floats(&[]),
            }
        } else {
            UniformInput::Scalar(std::array::from_fn(|index| {
                args.get(index + 1).map_or(0.0, Argument::number)
            }))
        };
        self.apply_uniform(setter, location, transpose, input)
    }

    #[inline]
    pub fn set_uniform_typed(
        &mut self,
        location: Option<ObjectHandle>,
        setter: UniformSetter,
        transpose: bool,
        input: UniformInput<'_>,
    ) -> Reply {
        // The fixed FIFO shapes are already length-checked by the reader.
        // All other inputs keep the original validation and error precedence.
        let written = match (setter, &input) {
            (UniformSetter::Float(UniformWidth::One), UniformInput::Scalar(values)) => {
                self.try_uniform_fixed::<1, 4>(location, [(values[0] as f32).to_bits()])
            }
            (UniformSetter::FloatList(UniformWidth::Three), UniformInput::ListWords([x, y, z])) => {
                self.try_uniform_fixed::<3, 12>(
                    location,
                    [x, y, z].map(|word| u32::from_le_bytes(*word)),
                )
            }
            (UniformSetter::FloatList(UniformWidth::Three), UniformInput::Floats([x, y, z])) => {
                self.try_uniform_fixed::<3, 12>(location, [x, y, z].map(|value| value.to_bits()))
            }
            _ => false,
        };
        if written {
            return Reply::Null;
        }
        let Some(location) = self.uniform_write_location(location) else {
            return Reply::Null;
        };
        self.apply_uniform(setter.shape(), location, transpose, input)
    }

    // The offsets belong to a location in this exact link. Resolve the
    // executable on each write rather than retaining any movable storage.
    #[inline]
    fn try_uniform_fixed<const N: usize, const BYTES: usize>(
        &mut self,
        handle: Option<ObjectHandle>,
        words: [u32; N],
    ) -> bool {
        let Some(handle) = handle.filter(|_| !self.is_context_lost()) else {
            return true;
        };
        let Some(index) = slot_index(
            &self.render.locations,
            handle,
            ObjectKind::UniformLocation,
            self.context_id,
        ) else {
            self.record_error(INVALID_OPERATION);
            return true;
        };
        let location = self.render.locations[index].value.as_ref().unwrap();
        let Some(write) = location
            .fixed_write
            .filter(|write| usize::from(write.width) == N)
        else {
            return false;
        };
        if self.render.current != Some(location.program) {
            self.record_error(INVALID_OPERATION);
            return true;
        }
        let program_index = self.render.current_program_index.unwrap();
        let program = self.render.programs[program_index].value.as_mut().unwrap();
        if !program.linked || program.link_generation != location.link_generation {
            self.record_error(INVALID_OPERATION);
            return true;
        }
        let executable = program.executable.as_mut().unwrap();
        if write.fragment.is_some() {
            executable.fragment_uniform_version =
                executable.fragment_uniform_version.saturating_add(1);
        }
        let words = words.map(quiet_float);
        if write.vertex.is_none() && write.fragment.is_none() {
            executable.values[location.uniform][write.query..write.query + N]
                .copy_from_slice(&words);
            return true;
        }
        let bytes = pack_float_words::<BYTES>(|i| words[i]);
        if let Some(start) = write.vertex {
            executable.vertex[start..start + BYTES].copy_from_slice(&bytes);
            if let Some(proof) = &mut self.render.repeat_draw {
                proof.vertex_changed = true;
            }
        }
        if let Some(start) = write.fragment {
            executable.fragment[start..start + BYTES].copy_from_slice(&bytes);
        }
        true
    }

    fn uniform_write_location(
        &mut self,
        handle: Option<ObjectHandle>,
    ) -> Option<(usize, usize, usize)> {
        if self.is_context_lost() || handle.is_none() {
            return None;
        }
        self.location(handle, self.render.current)
    }

    fn apply_uniform(
        &mut self,
        setter: Setter,
        (program_index, uniform_index, element): (usize, usize, usize),
        transpose: bool,
        input: UniformInput<'_>,
    ) -> Reply {
        if setter.dimension != 0 && transpose {
            self.record_error(INVALID_VALUE);
            return Reply::Null;
        }
        let length = match &input {
            UniformInput::Scalar(_) if !setter.vector => setter.width,
            UniformInput::Floats(values) if setter.vector && !setter.integer => values.len(),
            UniformInput::Ints(values) if setter.vector && setter.integer => values.len(),
            UniformInput::ListWords(values) if setter.vector => values.len(),
            _ => 0,
        };
        if length < setter.width || length % setter.width != 0 {
            self.record_error(INVALID_VALUE);
            return Reply::Null;
        }
        let executable = self.render.programs[program_index]
            .value
            .as_mut()
            .unwrap()
            .executable
            .as_mut()
            .unwrap();
        let write = &executable.uniform_writes[uniform_index];
        let sampler = write.kind == ScalarKind::Sampler;
        if usize::from(write.width) != setter.width
            || usize::from(write.dimension) != setter.dimension
            || write.kind != ScalarKind::Bool
                && matches!(write.kind, ScalarKind::Int | ScalarKind::Sampler) != setter.integer
        {
            self.record_error(INVALID_OPERATION);
            return Reply::Null;
        }
        let count = length / setter.width;
        if count > 1 && write.size == 1 && !write.array {
            self.record_error(INVALID_OPERATION);
            return Reply::Null;
        }
        let consumed = count.min(write.size - element) * setter.width;
        let word = |index: usize| -> u32 {
            if write.kind == ScalarKind::Float {
                let bits = match &input {
                    UniformInput::Scalar(values) => (values[index] as f32).to_bits(),
                    UniformInput::Floats(values) => values[index].to_bits(),
                    UniformInput::ListWords(values) => u32::from_le_bytes(values[index]),
                    UniformInput::Ints(_) => unreachable!("validated Float uniform input"),
                };
                // The old widening conversion quieted signaling NaNs. Preserve
                // sign, payload, infinities and signed zero without a round trip.
                return quiet_float(bits);
            }
            let numeric = match &input {
                UniformInput::Scalar(values) => values[index],
                UniformInput::Floats(values) => values[index] as f64,
                UniformInput::Ints(values) => values[index] as f64,
                UniformInput::ListWords(values) if setter.integer => {
                    i32::from_le_bytes(values[index]) as f64
                }
                UniformInput::ListWords(values) => f32::from_le_bytes(values[index]) as f64,
            };
            if write.kind == ScalarKind::Bool {
                u32::from(numeric != 0.0)
            } else {
                numeric as i32 as u32
            }
        };
        if sampler
            && (0..consumed).any(|index| {
                (word(index) as i32) < 0 || word(index) >= self.render.texture_unit_limit as u32
            })
        {
            self.record_error(INVALID_VALUE);
            return Reply::Null;
        }
        if write.fragment.is_some() {
            executable.fragment_uniform_version =
                executable.fragment_uniform_version.saturating_add(1);
        }
        let first = element * setter.width;
        let values = &mut executable.values[uniform_index];
        let stage_float = write.float_in_stage();
        if write.vertex.is_some() {
            if let Some(proof) = &mut self.render.repeat_draw {
                proof.vertex_changed = true;
            }
        }
        if stage_float {
            if !setter.vector && setter.width == 1 {
                let bits = word(0);
                write_stages(
                    write,
                    &mut executable.vertex,
                    &mut executable.fragment,
                    element,
                    bits.to_le_bytes(),
                );
                return Reply::Null;
            }
            // Linked descriptors certify each write's range. Only use
            // contiguous copies for the layouts that actually have that shape;
            // in a padded mat3 each fourth word must remain untouched.
            if consumed == setter.width {
                let vertex = &mut executable.vertex;
                let fragment = &mut executable.fragment;
                match (setter.width, setter.dimension, write.matrix_stride) {
                    (3, 0, _) => {
                        let packed = pack_float_words::<12>(&word);
                        write_stages(write, vertex, fragment, element, packed);
                        return Reply::Null;
                    }
                    (16, 4, 16) => {
                        let packed = pack_float_words::<64>(&word);
                        write_stages(write, vertex, fragment, element, packed);
                        return Reply::Null;
                    }
                    (9, 3, 16) => {
                        let packed = pack_float_words::<36>(&word);
                        for (stage, offset) in [(vertex, write.vertex), (fragment, write.fragment)]
                        {
                            if let Some(start) = offset {
                                let at = start + element * write.stride;
                                let columns = &mut stage[at..at + 44];
                                columns[..12].copy_from_slice(&packed[..12]);
                                columns[16..28].copy_from_slice(&packed[12..24]);
                                columns[32..44].copy_from_slice(&packed[24..36]);
                            }
                        }
                        return Reply::Null;
                    }
                    _ => {}
                }
            }
        }
        if !stage_float {
            for index in 0..consumed {
                values[first + index] = word(index);
            }
        }
        if !sampler {
            for (bytes, start) in [
                (&mut executable.vertex, write.vertex),
                (&mut executable.fragment, write.fragment),
            ] {
                if let Some(start) = start {
                    for index in 0..consumed {
                        let position = write.component_offset(index % setter.width);
                        let bits = if stage_float {
                            word(index)
                        } else {
                            values[first + index]
                        };
                        let offset =
                            start + (element + index / setter.width) * write.stride + position;
                        bytes[offset..offset + 4].copy_from_slice(&bits.to_le_bytes());
                    }
                }
            }
        } else {
            self.render.repeat_draw = None;
            executable.sampler_units_valid.set(None);
            executable.sampler_epoch = executable.sampler_epoch.saturating_add(1);
        }
        Reply::Null
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use UniformSetter::{Float, FloatList};
    use UniformWidth::{One, Three};

    #[test]
    fn fixed_writes_match_generic_versions_and_bits_across_locations_and_relinks() {
        let (mut core, program, ..) = crate::render_tests::scene();
        let layout = ProgramLayout {
            uniforms: vec![
                UniformInfo {
                    active: ActiveInfo {
                        name: "scalar[0]".into(),
                        size: 6,
                        ty: FLOAT,
                    },
                    vertex_offset: Some(0),
                    fragment_offset: None,
                    array_stride: 16,
                    matrix_stride: 0,
                },
                UniformInfo {
                    active: ActiveInfo {
                        name: "vector[0]".into(),
                        size: 2,
                        ty: FLOAT_VEC3,
                    },
                    vertex_offset: Some(96),
                    fragment_offset: Some(0),
                    array_stride: 16,
                    matrix_stride: 0,
                },
            ],
            vertex_bytes: 128,
            fragment_bytes: 32,
            ..Default::default()
        };
        let link = |core: &mut ContextCore, id, success| {
            let Reply::Link(request) = core.prepare_link(Some(program)) else {
                panic!("no link request")
            };
            assert!(core.commit_link(
                program,
                request.request_id,
                LinkOutcome {
                    artifact_id: id,
                    success,
                    log: String::new(),
                    layout: layout.clone(),
                }
            ));
        };
        link(&mut core, 200, true);
        let location = |core: &mut ContextCore, name: &str| {
            let Reply::Handle(location) = core.render_invoke(
                "getUniformLocation",
                &[
                    Argument::Handle(program),
                    Argument::Text(name.encode_utf16().collect()),
                ],
            ) else {
                panic!("no uniform location")
            };
            location
        };
        let scalars = [0, 1, 2, 3, 4, 5].map(|i| location(&mut core, &format!("scalar[{i}]")));
        let vectors = ["vector[0]", "vector[1]"].map(|name| location(&mut core, name));
        let packed = [0x7fa12345_u32, 0x80000000, 0xffc01234].map(u32::to_le_bytes);
        let read = |core: &ContextCore| {
            let exe = core.render.programs[program.slot as usize - 1]
                .value
                .as_ref()
                .unwrap()
                .executable
                .as_ref()
                .unwrap();
            (
                exe.vertex.clone(),
                exe.fragment.clone(),
                exe.fragment_uniform_version,
            )
        };
        let mut version = 0;
        for fast in [true, false] {
            for (i, scalar) in scalars.into_iter().enumerate() {
                let val = if i == 0 { -0.0 } else { i as f64 / 7.0 };
                let vector = vectors[i % 2];
                if fast {
                    core.set_uniform_typed(
                        Some(scalar),
                        Float(One),
                        false,
                        UniformInput::Scalar([val; 4]),
                    );
                    core.set_uniform_typed(
                        Some(vector),
                        FloatList(Three),
                        false,
                        UniformInput::ListWords(&packed),
                    );
                } else {
                    core.set_uniform(
                        "uniform1f",
                        &[Argument::Handle(scalar), Argument::Number(val)],
                    );
                    core.set_uniform(
                        "uniform3fv",
                        &[
                            Argument::Handle(vector),
                            Argument::Floats(packed.map(f32::from_le_bytes).into()),
                        ],
                    );
                }
                version += 1;
                assert_eq!(read(&core).2, version);
            }
            assert_eq!(core.get_error(), NO_ERROR);
            let (v, f, _) = read(&core);
            let exe = core.render.programs[program.slot as usize - 1]
                .value
                .as_ref()
                .unwrap()
                .executable
                .as_ref()
                .unwrap();
            assert!(exe.values.iter().all(Vec::is_empty));
            let query = std::array::from_fn::<_, 2, _>(|uniform| {
                (0..exe.uniform_writes[uniform].size)
                    .flat_map(|element| float_words(exe, uniform, element))
                    .collect::<Vec<_>>()
            });
            let expected = [0x7fe12345, 0x80000000, 0xffc01234];
            assert_eq!(query[1], expected.repeat(2));
            assert_eq!(
                query[0],
                [
                    0x80000000_u32,
                    (1.0_f32 / 7.0).to_bits(),
                    (2.0_f32 / 7.0).to_bits(),
                    (3.0_f32 / 7.0).to_bits(),
                    (4.0_f32 / 7.0).to_bits(),
                    (5.0_f32 / 7.0).to_bits()
                ]
            );
            for i in 0..2 {
                let row = i * 16;
                assert_eq!(
                    f[row..row + 12],
                    expected.map(u32::to_le_bytes).as_flattened()[..]
                );
                assert_eq!(f[row + 12..row + 16], [0; 4]);
            }
            assert_eq!(v[96..], f);
        }

        let initial_error = core.error_revision();
        for invalid in [
            ObjectHandle {
                context_id: 2,
                ..vectors[0]
            },
            ObjectHandle {
                generation: vectors[0].generation + 1,
                ..vectors[0]
            },
            scalars[0], // valid identity but wrong reflected shape
        ] {
            core.set_uniform_typed(
                Some(invalid),
                FloatList(Three),
                false,
                UniformInput::ListWords(&packed),
            );
            assert_eq!(core.get_error(), INVALID_OPERATION);
        }
        assert_eq!(core.error_revision(), initial_error + 3);
        assert_eq!(read(&core).2, 12);
        link(&mut core, 201, false);
        core.set_uniform_typed(
            Some(scalars[0]),
            Float(One),
            false,
            UniformInput::Scalar([1.0; 4]),
        );
        assert_eq!(core.get_error(), INVALID_OPERATION);
        link(&mut core, 202, true);
        let fresh = location(&mut core, "vector[0]");
        core.set_uniform_typed(
            Some(vectors[0]),
            FloatList(Three),
            false,
            UniformInput::ListWords(&packed),
        );
        assert_eq!(core.get_error(), INVALID_OPERATION);
        assert_eq!(read(&core).2, 0);
        core.set_uniform_typed(
            Some(fresh),
            FloatList(Three),
            false,
            UniformInput::ListWords(&packed[..2]),
        );
        assert_eq!(core.get_error(), INVALID_VALUE);
        assert_eq!(read(&core).2, 0);
        assert!(core.mark_lost());
        assert_eq!(core.get_error(), CONTEXT_LOST_WEBGL);
        core.set_uniform_typed(
            Some(fresh),
            FloatList(Three),
            false,
            UniformInput::ListWords(&packed),
        );
        assert_eq!(core.get_error(), NO_ERROR);
    }
}
