use super::*;

#[test]
fn retained_shader_and_program_names_survive_until_final_retirement() {
    let (mut core, program, vertex, _fragment, old_location, _buffer) = scene();
    core.render_invoke("deleteShader", &[h(vertex)]);
    core.render_invoke("shaderSource", &[h(vertex), s("replacement source")]);
    compile(&mut core, vertex, 4);
    assert!(matches!(
        core.render_invoke("getShaderSource", &[h(vertex)]),
        Reply::Text(_)
    ));
    assert_eq!(core.get_error(), NO_ERROR);

    core.render_invoke("deleteProgram", &[h(program)]);
    link(&mut core, program, 5, true);
    let location = handle(core.render_invoke("getUniformLocation", &[h(program), s("u_color")]));
    core.render_invoke("getUniform", &[h(program), h(old_location)]);
    assert_eq!(core.get_error(), INVALID_OPERATION);
    assert!(matches!(
        core.render_invoke("getUniform", &[h(program), h(location)]),
        Reply::Floats(_)
    ));
    assert_eq!(core.get_error(), NO_ERROR);
    core.render_invoke("useProgram", &[h(program)]);
    assert_eq!(core.get_error(), INVALID_OPERATION);
    assert!(matches!(
        core.render_invoke("drawArrays", &[n(TRIANGLES as f64), n(0.0), n(3.0)]),
        Reply::Draw(_)
    ));

    core.render_invoke("detachShader", &[h(program), h(vertex)]);
    assert!(matches!(
        core.render_invoke("getShaderParameter", &[h(vertex), n(0x8b80 as f64)]),
        Reply::Null
    ));
    assert_eq!(core.get_error(), INVALID_VALUE);
    core.render_invoke("useProgram", &[Argument::Null]);
    assert!(matches!(
        core.render_invoke("getProgramParameter", &[h(program), n(0x8b80 as f64)]),
        Reply::Null
    ));
    assert_eq!(core.get_error(), INVALID_VALUE);
    assert!(matches!(
        core.render_invoke("getUniformLocation", &[h(program), s("u_color")]),
        Reply::Null
    ));
    assert_eq!(core.get_error(), INVALID_VALUE);
    core.render_invoke("useProgram", &[h(program)]);
    assert_eq!(core.get_error(), INVALID_OPERATION);
}

fn n(value: f64) -> Argument {
    Argument::Number(value)
}
fn h(value: ObjectHandle) -> Argument {
    Argument::Handle(value)
}
fn s(value: &str) -> Argument {
    Argument::Text(value.encode_utf16().collect())
}
fn handle(reply: Reply) -> ObjectHandle {
    if let Reply::Handle(handle) = reply {
        handle
    } else {
        panic!("expected handle")
    }
}
fn compile(core: &mut ContextCore, shader: ObjectHandle, id: u32) {
    let Reply::Compile(request) = core.prepare_compile(Some(shader)) else {
        panic!("expected request")
    };
    assert!(core.commit_compile(
        shader,
        request.request_id,
        CompileOutcome {
            artifact_id: id,
            success: true,
            log: String::new()
        }
    ));
}
fn layout() -> ProgramLayout {
    ProgramLayout {
        attributes: vec![AttributeInfo {
            active: ActiveInfo {
                name: "a_position".into(),
                size: 1,
                ty: FLOAT_VEC2,
            },
            location: 0,
        }],
        uniforms: vec![UniformInfo {
            active: ActiveInfo {
                name: "u_color".into(),
                size: 1,
                ty: FLOAT_VEC4,
            },
            vertex_offset: None,
            fragment_offset: Some(0),
            array_stride: 0,
            matrix_stride: 0,
        }],
        vertex_bytes: 0,
        fragment_bytes: 16,
        samplers: vec![],
    }
}
fn link(core: &mut ContextCore, program: ObjectHandle, id: u32, success: bool) {
    let Reply::Link(request) = core.prepare_link(Some(program)) else {
        panic!("expected request")
    };
    assert!(core.commit_link(
        program,
        request.request_id,
        LinkOutcome {
            artifact_id: id,
            success,
            log: if success {
                String::new()
            } else {
                "link failed".into()
            },
            layout: layout()
        }
    ));
}
pub(crate) fn scene() -> (
    ContextCore,
    ObjectHandle,
    ObjectHandle,
    ObjectHandle,
    ObjectHandle,
    BufferHandle,
) {
    let mut core = ContextCore::new(1, 1024 * 1024).unwrap();
    core.configure_surface(16, 16);
    let vertex = handle(core.render_invoke("createShader", &[n(VERTEX_SHADER as f64)]));
    let fragment = handle(core.render_invoke("createShader", &[n(FRAGMENT_SHADER as f64)]));
    compile(&mut core, vertex, 1);
    compile(&mut core, fragment, 2);
    let program = handle(core.render_invoke("createProgram", &[]));
    core.render_invoke("attachShader", &[h(program), h(vertex)]);
    core.render_invoke("attachShader", &[h(program), h(fragment)]);
    link(&mut core, program, 3, true);
    core.render_invoke("useProgram", &[h(program)]);
    let location = handle(core.render_invoke("getUniformLocation", &[h(program), s("u_color")]));
    let buffer = core.create_buffer().unwrap();
    core.bind_buffer(ARRAY_BUFFER, Some(buffer));
    core.buffer_data_bytes(ARRAY_BUFFER, &[0; 24], STATIC_DRAW);
    core.render_invoke(
        "vertexAttribPointer",
        &[
            n(0.0),
            n(2.0),
            n(FLOAT as f64),
            Argument::Boolean(false),
            n(0.0),
            n(0.0),
        ],
    );
    core.render_invoke("enableVertexAttribArray", &[n(0.0)]);
    (core, program, vertex, fragment, location, buffer)
}
fn draw(core: &mut ContextCore) -> DrawSnapshot {
    let Reply::Draw(snapshot) = core.render_invoke("drawArrays", &[n(4.0), n(0.0), n(3.0)]) else {
        panic!("expected draw, error {}", core.get_error())
    };
    snapshot
}

#[test]
fn utf16_source_roundtrips_surrogates_nul_and_preserves_kind_ownership() {
    let mut core = ContextCore::new(1, 1024).unwrap();
    let shader = handle(core.render_invoke("createShader", &[n(VERTEX_SHADER as f64)]));
    let units = vec![0xd800, 0, 0xdc00, 0x4e2d];
    core.render_invoke("shaderSource", &[h(shader), Argument::Text(units.clone())]);
    let Reply::Text(source) = core.render_invoke("getShaderSource", &[h(shader)]) else {
        panic!()
    };
    assert_eq!(source, units);
    let Reply::Compile(request) = core.prepare_compile(Some(shader)) else {
        panic!()
    };
    assert_eq!(request.source, units);
    let buffer: ObjectHandle = core.create_buffer().unwrap().into();
    core.render_invoke("shaderSource", &[h(buffer), s("bad")]);
    assert_eq!(core.get_error(), INVALID_OPERATION);
    assert!(matches!(
        core.render_invoke("getShaderSource", &[h(shader)]),
        Reply::Text(_)
    ));
    assert_eq!(core.get_error(), NO_ERROR);
}

#[test]
fn installed_executable_survives_source_compile_and_attachment_changes_until_link() {
    let (mut core, program, vertex, fragment, location, _) = scene();
    core.render_invoke(
        "uniform4fv",
        &[h(location), Argument::Floats(vec![1.0, 0.0, 0.0, 1.0])],
    );
    core.render_invoke("shaderSource", &[h(fragment), s("different")]);
    compile(&mut core, fragment, 4);
    core.render_invoke("detachShader", &[h(program), h(vertex)]);
    core.render_invoke("deleteShader", &[h(vertex)]);
    let snapshot = draw(&mut core);
    assert_eq!(snapshot.artifact_id, 3);
    assert_eq!(&snapshot.fragment_uniforms[0..4], &1.0_f32.to_le_bytes());
    link(&mut core, program, 0, false);
    assert!(matches!(
        core.render_invoke("drawArrays", &[n(4.0), n(0.0), n(3.0)]),
        Reply::Null
    ));
    assert_eq!(core.get_error(), INVALID_OPERATION);
    core.render_invoke("uniform4f", &[h(location), n(0.0), n(1.0), n(0.0), n(1.0)]);
    assert_eq!(core.get_error(), INVALID_OPERATION);
    link(&mut core, program, 5, true);
    core.render_invoke("uniform4f", &[h(location), n(0.0), n(1.0), n(0.0), n(1.0)]);
    assert_eq!(core.get_error(), INVALID_OPERATION);
    let fresh = handle(core.render_invoke("getUniformLocation", &[h(program), s("u_color")]));
    let Reply::Floats(values) = core.render_invoke("getUniform", &[h(program), h(fresh)]) else {
        panic!()
    };
    assert_eq!(values, vec![0.0; 4]);
}

#[test]
fn uniform_snapshots_own_values_and_preserve_unrestricted_floats() {
    let (mut core, program, _, _, location, _) = scene();
    core.render_invoke(
        "uniform4f",
        &[
            h(location),
            n(f64::NAN),
            n(f64::INFINITY),
            n(f64::NEG_INFINITY),
            n(1.0),
        ],
    );
    let Reply::Floats(values) = core.render_invoke("getUniform", &[h(program), h(location)]) else {
        panic!()
    };
    assert!(values[0].is_nan());
    assert_eq!(values[1], f32::INFINITY);
    assert_eq!(values[2], f32::NEG_INFINITY);
    let before = draw(&mut core);
    core.render_invoke(
        "uniform4fv",
        &[h(location), Argument::Floats(vec![0.0, 1.0, 0.0, 1.0])],
    );
    assert!(f32::from_le_bytes(before.fragment_uniforms[0..4].try_into().unwrap()).is_nan());
    core.render_invoke(
        "uniform4fv",
        &[h(location), Argument::Floats(vec![1.0, 2.0, 3.0])],
    );
    assert_eq!(core.get_error(), INVALID_VALUE);
    core.render_invoke("uniform3f", &[h(location), n(1.0), n(2.0), n(3.0)]);
    assert_eq!(core.get_error(), INVALID_OPERATION);
}

#[test]
fn every_null_uniform_setter_is_neutral_without_a_current_program() {
    let mut core = ContextCore::new(1, 1024).unwrap();
    for operation in [
        "uniform1f",
        "uniform2f",
        "uniform3f",
        "uniform4f",
        "uniform1fv",
        "uniform2fv",
        "uniform3fv",
        "uniform4fv",
        "uniform1i",
        "uniform2i",
        "uniform3i",
        "uniform4i",
        "uniform1iv",
        "uniform2iv",
        "uniform3iv",
        "uniform4iv",
        "uniformMatrix2fv",
        "uniformMatrix3fv",
        "uniformMatrix4fv",
    ] {
        assert!(matches!(
            core.render_invoke(operation, &[Argument::Null, Argument::Floats(vec![1.0])]),
            Reply::Null
        ));
        assert_eq!(core.get_error(), NO_ERROR);
    }
}

#[test]
fn draw_references_resolve_only_to_the_current_buffer_version() {
    let (mut core, _, _, _, _, buffer) = scene();
    let before = draw(&mut core).attributes[0].data.unwrap();
    assert_eq!(before.handle, buffer);
    assert_eq!(before.byte_length, 24);
    let owned = core
        .draw_buffer_bytes(buffer, 1.0, 1.0, before.byte_length)
        .unwrap()
        .to_vec();

    core.buffer_sub_data(ARRAY_BUFFER, 0.0, &[9, 8, 7, 6]);
    let after = draw(&mut core).attributes[0].data.unwrap();
    assert_eq!(after.storage_generation, before.storage_generation);
    assert_eq!(after.content_version, 2);
    assert_eq!(&owned[..4], &[0; 4]);
    assert!(core
        .draw_buffer_bytes(buffer, 1.0, 1.0, before.byte_length)
        .is_none());
    assert_eq!(
        &core
            .draw_buffer_bytes(buffer, 1.0, 2.0, after.byte_length)
            .unwrap()[..4],
        &[9, 8, 7, 6]
    );
    core.delete_buffer(Some(buffer));
    assert!(matches!(
        core.render_invoke("drawArrays", &[n(4.0), n(0.0), n(3.0)]),
        Reply::Null
    ));
    assert_eq!(core.get_error(), INVALID_OPERATION);
    assert!(core
        .draw_buffer_bytes(buffer, 1.0, 2.0, after.byte_length)
        .is_none());
}

#[test]
fn indexed_draw_checks_u8_u16_alignment_ranges_and_attribute_bounds() {
    let (mut core, _, _, _, _, _) = scene();
    let index = core.create_buffer().unwrap();
    core.bind_buffer(ELEMENT_ARRAY_BUFFER, Some(index));
    core.buffer_data_bytes(ELEMENT_ARRAY_BUFFER, &[0, 1, 2], STATIC_DRAW);
    let Reply::Draw(snapshot) =
        core.render_invoke("drawElements", &[n(4.0), n(3.0), n(0x1401 as f64), n(0.0)])
    else {
        panic!()
    };
    assert_eq!(snapshot.vertex_count, 3);
    core.buffer_data_bytes(ELEMENT_ARRAY_BUFFER, &[0, 0, 1, 0, 2, 0], STATIC_DRAW);
    assert!(matches!(
        core.render_invoke("drawElements", &[n(4.0), n(3.0), n(0x1403 as f64), n(0.0)]),
        Reply::Draw(_)
    ));
    for (count, offset) in [(3.0, 1.0), (4.0, 0.0)] {
        core.render_invoke(
            "drawElements",
            &[n(4.0), n(count), n(0x1403 as f64), n(offset)],
        );
        assert_eq!(core.get_error(), INVALID_OPERATION);
    }
    core.buffer_sub_data(ELEMENT_ARRAY_BUFFER, 4.0, &[3, 0]);
    core.render_invoke("drawElements", &[n(4.0), n(3.0), n(0x1403 as f64), n(0.0)]);
    assert_eq!(core.get_error(), INVALID_OPERATION);
}

#[test]
fn deletion_retains_attached_shader_and_current_program_until_references_release() {
    let (mut core, program, vertex, _, _, _) = scene();
    core.render_invoke("deleteShader", &[h(vertex)]);
    assert!(matches!(
        core.render_invoke("isShader", &[h(vertex)]),
        Reply::Boolean(true)
    ));
    core.render_invoke("deleteProgram", &[h(program)]);
    assert!(matches!(
        core.render_invoke("isProgram", &[h(program)]),
        Reply::Boolean(true)
    ));
    assert_eq!(draw(&mut core).artifact_id, 3);
    core.render_invoke("useProgram", &[Argument::Null]);
    assert!(matches!(
        core.render_invoke("isProgram", &[h(program)]),
        Reply::Boolean(false)
    ));
    assert!(matches!(
        core.render_invoke("isShader", &[h(vertex)]),
        Reply::Boolean(false)
    ));
    let releases = core.take_artifact_releases();
    assert!(releases.contains(&1));
    assert!(releases.contains(&3));
}

#[test]
fn stale_compile_commit_and_foreign_programs_cannot_change_state() {
    let (mut core, program, vertex, _, _, _) = scene();
    let Reply::Compile(request) = core.prepare_compile(Some(vertex)) else {
        panic!()
    };
    core.render_invoke("shaderSource", &[h(vertex), s("changed")]);
    assert!(!core.commit_compile(
        vertex,
        request.request_id,
        CompileOutcome {
            artifact_id: 9,
            success: true,
            log: String::new()
        }
    ));
    core.render_invoke(
        "useProgram",
        &[h(ObjectHandle {
            context_id: 2,
            ..program
        })],
    );
    assert_eq!(core.get_error(), INVALID_OPERATION);
    assert_eq!(draw(&mut core).artifact_id, 3);
    core.mark_lost();
    assert_eq!(core.get_error(), CONTEXT_LOST_WEBGL);
    assert!(matches!(
        core.render_invoke("createProgram", &[]),
        Reply::Null
    ));
    core.render_invoke("uniform4f", &[h(program)]);
    assert_eq!(core.get_error(), NO_ERROR);
}

#[test]
fn attribute_vector_length_and_null_buffer_pointer_follow_webgl_rules() {
    let (mut core, _, _, _, _, _) = scene();
    core.render_invoke("vertexAttrib4f", &[n(0.0), n(1.0), n(2.0), n(3.0), n(4.0)]);
    core.render_invoke(
        "vertexAttrib4fv",
        &[n(0.0), Argument::Floats(vec![9.0, 8.0, 7.0])],
    );
    assert_eq!(core.get_error(), INVALID_VALUE);
    let Reply::Floats(values) = core.render_invoke("getVertexAttrib", &[n(0.0), n(0x8626 as f64)])
    else {
        panic!()
    };
    assert_eq!(values, [1.0, 2.0, 3.0, 4.0]);
    core.bind_buffer(ARRAY_BUFFER, None);
    core.render_invoke(
        "vertexAttribPointer",
        &[
            n(0.0),
            n(2.0),
            n(FLOAT as f64),
            Argument::Boolean(false),
            n(0.0),
            n(0.0),
        ],
    );
    assert_eq!(core.get_error(), NO_ERROR);
    assert!(matches!(
        core.render_invoke("getVertexAttrib", &[n(0.0), n(0x889f as f64)]),
        Reply::Null
    ));
    core.render_invoke(
        "vertexAttribPointer",
        &[
            n(0.0),
            n(2.0),
            n(FLOAT as f64),
            Argument::Boolean(false),
            n(0.0),
            n(4.0),
        ],
    );
    assert_eq!(core.get_error(), INVALID_OPERATION);
}

fn install_layout(core: &mut ContextCore, program: ObjectHandle, layout: ProgramLayout) {
    let Reply::Link(request) = core.prepare_link(Some(program)) else {
        panic!()
    };
    assert!(core.commit_link(
        program,
        request.request_id,
        LinkOutcome {
            artifact_id: 100,
            success: true,
            log: String::new(),
            layout
        }
    ));
}
fn uniform_info(
    name: &str,
    ty: u32,
    size: u32,
    offset: usize,
    array_stride: usize,
    matrix_stride: usize,
) -> UniformInfo {
    UniformInfo {
        active: ActiveInfo {
            name: name.into(),
            ty,
            size,
        },
        vertex_offset: Some(offset),
        fragment_offset: Some(offset),
        array_stride,
        matrix_stride,
    }
}

#[test]
fn typed_uniforms_preserve_i32_bool_matrix_array_values_and_padding() {
    let (mut core, program, _, _, _, _) = scene();
    let mut layout = layout();
    layout.uniforms = vec![
        uniform_info("u_int", 0x8b55, 1, 0, 0, 0),
        uniform_info("u_bool", 0x8b58, 1, 16, 0, 0),
        uniform_info("u_matrix[0]", 0x8b5b, 2, 32, 48, 16),
        uniform_info("u_array[0]", FLOAT_VEC2, 3, 128, 16, 0),
        uniform_info("u_float", FLOAT, 1, 176, 0, 0),
        uniform_info("u_single_array", FLOAT, 1, 180, 16, 0),
    ];
    layout.vertex_bytes = 192;
    layout.fragment_bytes = 192;
    install_layout(&mut core, program, layout);
    let int = handle(core.render_invoke("getUniformLocation", &[h(program), s("u_int")]));
    let integers = vec![i32::MAX, i32::MIN, 16_777_217, -16_777_217];
    core.render_invoke("uniform4iv", &[h(int), Argument::Ints(integers.clone())]);
    let Reply::Ints(values) = core.render_invoke("getUniform", &[h(program), h(int)]) else {
        panic!()
    };
    assert_eq!(values, integers);
    let boolean = handle(core.render_invoke("getUniformLocation", &[h(program), s("u_bool")]));
    core.render_invoke(
        "uniform3fv",
        &[h(boolean), Argument::Floats(vec![-0.0, f32::NAN, -1.0])],
    );
    let Reply::Booleans(values) = core.render_invoke("getUniform", &[h(program), h(boolean)])
    else {
        panic!()
    };
    assert_eq!(values, [false, true, true]);
    let matrix = handle(core.render_invoke("getUniformLocation", &[h(program), s("u_matrix")]));
    core.render_invoke(
        "uniformMatrix3fv",
        &[
            h(matrix),
            Argument::Boolean(false),
            Argument::Floats((1..=18).map(|value| value as f32).collect()),
        ],
    );
    let matrix_second =
        handle(core.render_invoke("getUniformLocation", &[h(program), s("u_matrix[1]")]));
    let Reply::Floats(values) = core.render_invoke("getUniform", &[h(program), h(matrix_second)])
    else {
        panic!()
    };
    assert_eq!(
        values,
        (10..=18).map(|value| value as f32).collect::<Vec<_>>()
    );
    let array = handle(core.render_invoke("getUniformLocation", &[h(program), s("u_array")]));
    core.render_invoke(
        "uniform2fv",
        &[
            h(array),
            Argument::Floats((1..=10).map(|value| value as f32).collect()),
        ],
    );
    assert_eq!(core.get_error(), NO_ERROR);
    let single_array =
        handle(core.render_invoke("getUniformLocation", &[h(program), s("u_single_array")]));
    core.render_invoke(
        "uniform1fv",
        &[h(single_array), Argument::Floats(vec![4.0, 5.0, 6.0])],
    );
    assert_eq!(core.get_error(), NO_ERROR);
    assert!(matches!(
        core.render_invoke("getUniform", &[h(program), h(single_array)]),
        Reply::Number(4.0)
    ));
    let Reply::Active(active) = core.render_invoke("getActiveUniform", &[h(program), n(5.0)])
    else {
        panic!()
    };
    assert_eq!(active.name, "u_single_array[0]");
    let snapshot = draw(&mut core);
    let bytes = &snapshot.vertex_uniforms;
    assert_eq!(
        i32::from_le_bytes(bytes[0..4].try_into().unwrap()),
        i32::MAX
    );
    assert_eq!(
        i32::from_le_bytes(bytes[8..12].try_into().unwrap()),
        16_777_217
    );
    assert_eq!(f32::from_le_bytes(bytes[32..36].try_into().unwrap()), 1.0);
    assert_eq!(f32::from_le_bytes(bytes[48..52].try_into().unwrap()), 4.0);
    assert_eq!(&bytes[44..48], &[0; 4]);
    assert_eq!(f32::from_le_bytes(bytes[80..84].try_into().unwrap()), 10.0);
    assert_eq!(f32::from_le_bytes(bytes[160..164].try_into().unwrap()), 5.0);
    assert_eq!(&bytes[176..180], &[0; 4]);
    core.render_invoke(
        "uniformMatrix3fv",
        &[
            h(matrix),
            Argument::Boolean(true),
            Argument::Floats(vec![0.0; 9]),
        ],
    );
    assert_eq!(core.get_error(), INVALID_VALUE);
    core.render_invoke("uniform4fv", &[h(int), Argument::Floats(vec![1.0; 4])]);
    assert_eq!(core.get_error(), INVALID_OPERATION);
    core.render_invoke("useProgram", &[Argument::Null]);
    let Reply::Ints(values) = core.render_invoke("getUniform", &[h(program), h(int)]) else {
        panic!()
    };
    assert_eq!(values, integers);
}

#[test]
fn known_uniform_commands_preserve_location_errors_and_lost_context_noops() {
    let (mut core, program, _, _, _, _) = scene();
    core.set_uniform("uniform1f", &[Argument::Null, n(1.0)]);
    assert_eq!(core.get_error(), 0);
    core.set_uniform("uniform1f", &[h(program), n(1.0)]);
    assert_eq!(core.get_error(), INVALID_OPERATION);
    assert!(core.mark_lost());
    assert_eq!(core.get_error(), CONTEXT_LOST_WEBGL);
    assert!(matches!(
        core.set_uniform("uniform1f", &[h(program), n(1.0)]),
        Reply::Null
    ));
    assert_eq!(core.get_error(), 0);
}

#[test]
fn scalar_sampler_units_and_scalar_boolean_getters_use_declared_types() {
    let (mut core, program, _, _, _, _) = scene();
    let mut layout = layout();
    layout.uniforms = vec![uniform_info("u_boolean", 0x8b56, 1, 0, 0, 0)];
    layout.vertex_bytes = 16;
    layout.fragment_bytes = 16;
    layout.samplers = vec![ActiveInfo {
        name: "u_texture".into(),
        ty: 0x8b5e,
        size: 1,
    }];
    install_layout(&mut core, program, layout);
    let boolean = handle(core.render_invoke("getUniformLocation", &[h(program), s("u_boolean")]));
    core.render_invoke("uniform1f", &[h(boolean), n(f64::NAN)]);
    assert!(matches!(
        core.render_invoke("getUniform", &[h(program), h(boolean)]),
        Reply::Boolean(true)
    ));
    let sampler = handle(core.render_invoke("getUniformLocation", &[h(program), s("u_texture")]));
    core.render_invoke("uniform1i", &[h(sampler), n(7.0)]);
    assert!(matches!(
        core.render_invoke("getUniform", &[h(program), h(sampler)]),
        Reply::Number(7.0)
    ));
    core.render_invoke("uniform1iv", &[h(sampler), Argument::Ints(vec![8])]);
    assert_eq!(core.get_error(), INVALID_VALUE);
    core.render_invoke("uniform1f", &[h(sampler), n(1.0)]);
    assert_eq!(core.get_error(), INVALID_OPERATION);
    assert!(matches!(
        core.render_invoke("getUniform", &[h(program), h(sampler)]),
        Reply::Number(7.0)
    ));
}

#[test]
fn raster_snapshots_preserve_state_and_failed_calls_are_atomic() {
    let (mut core, _, _, _, _, _) = scene();
    for cap in [0x0be2, 0x0b44, 0x0b71, 0x0c11] {
        core.render_invoke("enable", &[n(cap as f64)]);
    }
    core.render_invoke("scissor", &[n(-1.0), n(2.0), n(8.0), n(9.0)]);
    core.render_invoke(
        "colorMask",
        &[
            Argument::Boolean(true),
            Argument::Boolean(false),
            Argument::Boolean(true),
            Argument::Boolean(false),
        ],
    );
    core.render_invoke("depthRange", &[n(-1.0), n(2.0)]);
    core.render_invoke("depthFunc", &[n(0x203 as f64)]);
    core.render_invoke("depthMask", &[Argument::Boolean(false)]);
    core.render_invoke("frontFace", &[n(0x900 as f64)]);
    core.render_invoke(
        "blendFuncSeparate",
        &[n(0x302 as f64), n(0x303 as f64), n(1.0), n(0.0)],
    );
    let before = draw(&mut core);
    assert_eq!(before.state.scissor, [-1, 2, 8, 9]);
    assert_eq!(before.state.color_mask, [true, false, true, false]);
    assert_eq!(before.state.depth_range, [0.0, 1.0]);
    assert!(
        before.state.blend
            && before.state.cull
            && before.state.depth_test
            && before.state.scissor_test
    );
    core.render_invoke("scissor", &[n(0.0), n(0.0), n(-1.0), n(1.0)]);
    assert_eq!(core.get_error(), INVALID_VALUE);
    core.render_invoke("depthRange", &[n(0.9), n(0.1)]);
    assert_eq!(core.get_error(), INVALID_OPERATION);
    core.render_invoke(
        "blendFuncSeparate",
        &[n(1.0), n(0.0), n(1.0), n(0x308 as f64)],
    );
    assert_eq!(core.get_error(), INVALID_ENUM);
    assert_eq!(draw(&mut core).state, before.state);
    core.render_invoke("cullFace", &[n(0x408 as f64)]);
    assert!(matches!(
        core.render_invoke("drawArrays", &[n(4.0), n(0.0), n(3.0)]),
        Reply::Null
    ));
    assert_eq!(core.get_error(), NO_ERROR);
}

#[test]
fn borrowed_uniform_words_preserve_packing_and_validation_precedence() {
    use UniformSetter::*;
    use UniformWidth::*;
    let (mut core, program, _, _, stale, _) = scene();
    let mut layout = layout();
    layout.uniforms = vec![
        uniform_info("scalar", FLOAT, 1, 0, 0, 0),
        uniform_info("vector", FLOAT_VEC3, 1, 4, 0, 0),
        uniform_info("matrix", 0x8b5a, 1, 16, 0, 16),
    ];
    layout.vertex_bytes = 48;
    layout.fragment_bytes = 48;
    install_layout(&mut core, program, layout);
    let [scalar, vector, matrix] = ["scalar", "vector", "matrix"]
        .map(|name| handle(core.render_invoke("getUniformLocation", &[h(program), s(name)])));
    core.set_uniform_typed(
        Some(scalar),
        Float(One),
        false,
        UniformInput::Scalar([-0.0, 1.0, 2.0, 3.0]),
    );
    let vector_words = [1.25_f32, -2.0, f32::INFINITY].map(f32::to_le_bytes);
    let matrix_words = [1.0_f32, 2.0, 3.0, 4.0].map(f32::to_le_bytes);
    core.set_uniform_typed(
        Some(vector),
        FloatList(Three),
        false,
        UniformInput::ListWords(&vector_words),
    );
    core.set_uniform_typed(
        Some(matrix),
        Matrix2,
        false,
        UniformInput::ListWords(&matrix_words),
    );
    assert_eq!(core.get_error(), NO_ERROR);

    for (location, setter, transpose, words, err) in [
        (
            Some(vector),
            FloatList(Three),
            false,
            &vector_words[..2],
            INVALID_VALUE,
        ),
        (
            Some(vector),
            FloatList(Two),
            false,
            &vector_words[..2],
            INVALID_OPERATION,
        ),
        (
            Some(matrix),
            Matrix2,
            true,
            &matrix_words[..],
            INVALID_VALUE,
        ),
        (
            Some(matrix),
            Matrix2,
            false,
            &matrix_words[..3],
            INVALID_VALUE,
        ),
        (
            Some(stale),
            Matrix2,
            true,
            &matrix_words[..0],
            INVALID_OPERATION,
        ),
        (None, Matrix2, true, &matrix_words[..0], NO_ERROR),
    ] {
        core.set_uniform_typed(location, setter, transpose, UniformInput::ListWords(words));
        assert_eq!(core.get_error(), err);
    }

    let snapshot = draw(&mut core);
    assert_eq!(snapshot.vertex_uniforms, snapshot.fragment_uniforms);
    let bytes = snapshot.vertex_uniforms;
    assert_eq!(&bytes[0..4], &(-0.0_f32).to_le_bytes());
    assert_eq!(&bytes[4..16], vector_words.as_flattened());
    assert_eq!(&bytes[16..24], matrix_words[..2].as_flattened());
    assert_eq!(&bytes[24..32], &[0; 8]);
    assert_eq!(&bytes[32..40], matrix_words[2..].as_flattened());
    assert!(core.mark_lost());
    assert_eq!(core.get_error(), CONTEXT_LOST_WEBGL);
    core.set_uniform_typed(Some(stale), Matrix2, true, UniformInput::ListWords(&[]));
    assert_eq!(core.get_error(), NO_ERROR);
}

#[test]
fn scalar_and_vec3_descriptors_preserve_stage_offsets_and_array_truncation() {
    use UniformSetter::*;
    use UniformWidth::*;
    let (mut core, program, _, _, stale, _) = scene();
    let mut layout = layout();
    let mut scalar = uniform_info("scalar", FLOAT, 1, 0, 0, 0);
    scalar.fragment_offset = Some(12);
    let mut vector = uniform_info("vector[0]", FLOAT_VEC3, 2, 16, 16, 0);
    vector.fragment_offset = Some(32);
    layout.uniforms = vec![scalar, vector];
    layout.vertex_bytes = 48;
    layout.fragment_bytes = 64;
    install_layout(&mut core, program, layout);
    let [scalar, first, second] = ["scalar", "vector[0]", "vector[1]"]
        .map(|name| handle(core.render_invoke("getUniformLocation", &[h(program), s(name)])));
    let foreign = ObjectHandle {
        context_id: core.context_id + 1,
        ..scalar
    };
    for (location, error) in [
        (None, NO_ERROR),
        (Some(stale), INVALID_OPERATION),
        (Some(foreign), INVALID_OPERATION),
    ] {
        core.set_uniform_typed(location, Float(One), false, UniformInput::Scalar([99.0; 4]));
        assert_eq!(core.get_error(), error);
    }
    core.set_uniform_typed(
        Some(scalar),
        Float(One),
        false,
        UniformInput::Scalar([-0.0; 4]),
    );
    core.set_uniform_typed(
        Some(first),
        FloatList(Three),
        false,
        UniformInput::Floats(&[1.0, 2.0, 3.0, 4.0, 5.0, 6.0]),
    );
    let words = [-0.0_f32, f32::NAN, f32::INFINITY, 8.0, 9.0, 10.0].map(f32::to_le_bytes);
    core.set_uniform_typed(
        Some(second),
        FloatList(Three),
        false,
        UniformInput::ListWords(&words),
    );
    core.set_uniform_typed(
        Some(second),
        IntList(Three),
        false,
        UniformInput::ListWords(&words),
    );
    assert_eq!(core.get_error(), INVALID_OPERATION);
    core.set_uniform_typed(
        Some(first),
        FloatList(Three),
        false,
        UniformInput::ListWords(&words[..4]),
    );
    assert_eq!(core.get_error(), INVALID_VALUE);
    let Reply::Floats(value) = core.render_invoke("getUniform", &[h(program), h(second)]) else {
        panic!()
    };
    assert_eq!(value[0].to_bits(), (-0.0_f32).to_bits());
    assert!(value[1].is_nan());
    assert_eq!(value[2], f32::INFINITY);
    let snapshot = draw(&mut core);
    for (bytes, scalar, array) in [
        (snapshot.vertex_uniforms, 0, 16),
        (snapshot.fragment_uniforms, 12, 32),
    ] {
        assert_eq!(&bytes[scalar..scalar + 4], &(-0.0_f32).to_le_bytes());
        assert_eq!(
            &bytes[array..array + 12],
            [1.0_f32, 2.0, 3.0].map(f32::to_le_bytes).as_flattened()
        );
        assert_eq!(&bytes[array + 12..array + 16], &[0; 4]);
        assert_eq!(&bytes[array + 16..array + 28], words[..3].as_flattened());
    }
    core.render_invoke("useProgram", &[Argument::Null]);
    core.set_uniform_typed(
        Some(scalar),
        Float(One),
        false,
        UniformInput::Scalar([1.0; 4]),
    );
    assert_eq!(core.get_error(), INVALID_OPERATION);
}

#[test]
fn geometry_proof_rechecks_ranges_and_mutated_storage() {
    let (mut core, program, _, _, _, buffer) = scene();
    let index = core.create_buffer().unwrap();
    core.bind_buffer(ELEMENT_ARRAY_BUFFER, Some(index));
    core.buffer_data_bytes(ELEMENT_ARRAY_BUFFER, &[0, 1, 2, 3], STATIC_DRAW);
    let mut scratch = Vec::new();
    let draw = |core: &mut ContextCore, count, previous, scratch: &mut Vec<_>| {
        core.plan_draw(
            true,
            [4.0, count, 0x1401 as f64, 0.0],
            None,
            previous,
            scratch,
        )
    };
    let first = draw(&mut core, 3.0, None, &mut scratch).unwrap();
    let previous = Some((first.geometry_key, first.snapshot.indices));
    assert_eq!(first.snapshot.attributes.len(), 1);
    let hit = draw(&mut core, 2.0, previous, &mut scratch).unwrap();
    assert!(hit.geometry_hit);
    assert!(hit.snapshot.attributes.is_empty());
    assert_eq!(hit.snapshot.vertex_count, 2);
    assert!(draw(&mut core, 4.0, previous, &mut scratch).is_none());
    assert_eq!(core.get_error(), INVALID_OPERATION);
    core.buffer_sub_data(ELEMENT_ARRAY_BUFFER, 0.0, &[3]);
    assert!(draw(&mut core, 2.0, previous, &mut scratch).is_none());
    assert_eq!(core.get_error(), INVALID_OPERATION);
    core.buffer_sub_data(ELEMENT_ARRAY_BUFFER, 0.0, &[0]);
    core.buffer_data_size(ARRAY_BUFFER, 8.0, STATIC_DRAW);
    assert!(draw(&mut core, 3.0, previous, &mut scratch).is_none());
    assert_eq!(core.get_error(), INVALID_OPERATION);
    core.buffer_data_size(ARRAY_BUFFER, 32.0, STATIC_DRAW);
    let restored = draw(&mut core, 3.0, previous, &mut scratch).unwrap();
    assert!(!restored.geometry_hit);
    assert_ne!(restored.snapshot.indices, first.snapshot.indices);
    assert_ne!(
        restored.snapshot.attributes[0].data,
        first.snapshot.attributes[0].data
    );
    link(&mut core, program, 44, true);
    let relinked = draw(
        &mut core,
        3.0,
        Some((restored.geometry_key, restored.snapshot.indices)),
        &mut scratch,
    )
    .unwrap();
    assert!(!relinked.geometry_hit);
    assert_eq!(relinked.snapshot.artifact_id, 44);
    core.delete_buffer(Some(buffer));
    assert!(draw(&mut core, 3.0, previous, &mut scratch).is_none());
    assert_eq!(core.get_error(), INVALID_OPERATION);
    core.render_invoke("disableVertexAttribArray", &[n(0.0)]);
    core.render_invoke("vertexAttrib4f", &[n(0.0), n(-0.0), n(2.0), n(3.0), n(4.0)]);
    let constant = draw(&mut core, 3.0, previous, &mut scratch).unwrap();
    assert_eq!(
        constant.snapshot.attributes[0].constant[0].to_bits(),
        (-0.0_f32).to_bits()
    );
    assert!(constant.snapshot.attributes[0].data.is_none());
}

#[test]
fn cached_geometry_preserves_missing_buffer_target_and_stencil_precedence() {
    let (mut core, _, _, _, _, _) = scene();
    core.configure_context_attributes(true, true, true);
    let index = core.create_buffer().unwrap();
    core.bind_buffer(ELEMENT_ARRAY_BUFFER, Some(index));
    core.buffer_data_bytes(ELEMENT_ARRAY_BUFFER, &[0, 1, 2, 3], STATIC_DRAW);
    let draw = |core: &mut ContextCore, count| {
        core.plan_draw(
            true,
            [4.0, count, 0x1401 as f64, 0.0],
            None,
            None,
            &mut Vec::new(),
        )
    };
    assert!(draw(&mut core, 3.0).is_some());
    let framebuffer = handle(core.render_invoke("createFramebuffer", &[]));
    core.render_invoke("bindFramebuffer", &[n(0x8d40 as f64), h(framebuffer)]);
    assert!(draw(&mut core, 4.0).is_none()); // Incomplete target wins over vertex range.
    assert_eq!(core.get_error(), INVALID_FRAMEBUFFER_OPERATION);
    core.render_invoke("enableVertexAttribArray", &[n(1.0)]);
    assert!(draw(&mut core, 4.0).is_none()); // Even an inactive attribute must be backed.
    assert_eq!(core.get_error(), INVALID_OPERATION);
    core.render_invoke("disableVertexAttribArray", &[n(1.0)]);
    core.render_invoke("bindFramebuffer", &[n(0x8d40 as f64), Argument::Null]);
    assert!(draw(&mut core, 3.0).is_some());
    core.render_invoke("enable", &[n(0x0b90 as f64)]);
    core.render_invoke("stencilMaskSeparate", &[n(0x0404 as f64), n(0.0)]);
    assert!(draw(&mut core, 2.0).is_none());
    assert_eq!(core.get_error(), INVALID_OPERATION);
    // Stencil rejection precedes the index walk, retaining the previous exact range.
    let storage = core.slots[index.slot as usize - 1].buffer.as_ref().unwrap();
    assert_eq!(storage.last_index_range.as_ref().unwrap().range, 0..3);
}

#[test]
fn fragment_write_versions_follow_validated_numeric_writes_and_link_generations() {
    use UniformSetter::*;
    use UniformWidth::*;
    let (mut core, program, _, _, stale, _) = scene();
    let mut layout = layout();
    layout.vertex_bytes = 16;
    layout.fragment_bytes = 64;
    let mut shared = uniform_info("shared", FLOAT, 1, 4, 0, 0);
    shared.fragment_offset = Some(16);
    let mut vec3 = uniform_info("vec3", FLOAT_VEC3, 1, 0, 0, 0);
    vec3.vertex_offset = None;
    vec3.fragment_offset = Some(32);
    let mut vertex = uniform_info("vertex", FLOAT, 1, 0, 0, 0);
    vertex.fragment_offset = None;
    layout.uniforms.extend([vertex, shared, vec3]);
    layout.samplers.push(ActiveInfo {
        name: "sampler".into(),
        size: 1,
        ty: 0x8b5e,
    });
    install_layout(&mut core, program, layout);
    let [color, vertex, shared, vec3, sampler] = ["u_color", "vertex", "shared", "vec3", "sampler"]
        .map(|name| handle(core.render_invoke("getUniformLocation", &[h(program), s(name)])));
    let first = draw(&mut core);
    assert_eq!(first.fragment_uniform_version, 0);
    for (location, setter, error) in [
        (Some(vertex), Float(One), NO_ERROR),
        (Some(sampler), Int(One), NO_ERROR),
        (Some(color), Int(Four), INVALID_OPERATION),
        (Some(stale), Float(Four), INVALID_OPERATION),
        (None, Float(Four), NO_ERROR),
    ] {
        core.set_uniform_typed(location, setter, false, UniformInput::Scalar([0.0; 4]));
        assert_eq!(core.get_error(), error);
        assert_eq!(draw(&mut core).fragment_uniform_version, 0);
    }
    for version in 1..=2 {
        core.set_uniform_typed(
            Some(shared),
            Float(One),
            false,
            UniformInput::Scalar([0.25; 4]),
        );
        let snapshot = draw(&mut core);
        assert_eq!(snapshot.fragment_uniform_version, version);
        assert_eq!(&snapshot.vertex_uniforms[4..8], &0.25_f32.to_le_bytes());
        assert_eq!(&snapshot.fragment_uniforms[16..20], &0.25_f32.to_le_bytes());
    }
    core.set_uniform_typed(
        Some(vec3),
        FloatList(Three),
        false,
        UniformInput::Floats(&[1.0, 2.0, 3.0]),
    );
    assert_eq!(draw(&mut core).fragment_uniform_version, 3);
    core.set_uniform_typed(
        Some(color),
        Float(Four),
        false,
        UniformInput::Scalar([1.0; 4]),
    );
    assert_eq!(draw(&mut core).fragment_uniform_version, 4);
    assert_eq!(first.fragment_uniforms, vec![0; 64]);
    link(&mut core, program, 99, true);
    let relinked = draw(&mut core);
    assert_eq!(relinked.fragment_uniform_version, 0);
    assert_ne!(relinked.link_generation, first.link_generation);
    assert_eq!(relinked.fragment_uniforms, vec![0; 16]);
}

#[test]
fn repeat_proof_never_crosses_mutations_errors_or_reply_boundaries() {
    let numbers = [4.0, 0.0, 3.0, 0.0];
    let (mut core, program, _, _, fragment, buffer) = scene();
    core.begin_draw_reply();
    let arm = |core: &mut ContextCore| {
        let plan = core
            .plan_draw(false, numbers, None, None, &mut Vec::new())
            .unwrap();
        core.arm_repeat_draw(false, numbers, &plan.snapshot);
        assert!(core.repeated_draw_vertex(false, numbers).is_some());
        assert!(core
            .repeated_draw_vertex(false, [4.0, 0.0, 0.0, 0.0])
            .is_none());
        assert!(core.repeated_draw_vertex(true, numbers).is_none());
    };
    arm(&mut core);
    core.buffer_sub_data(ARRAY_BUFFER, 0.0, &[13]);
    assert!(core.repeated_draw_vertex(false, numbers).is_none());
    arm(&mut core);
    core.configure_surface(32, 24);
    assert!(core.repeated_draw_vertex(false, numbers).is_none());
    arm(&mut core);
    core.render_invoke("stencilMask", &[n(1.0)]);
    assert!(core.repeated_draw_vertex(false, numbers).is_none());
    arm(&mut core);
    core.set_uniform_typed(
        Some(fragment),
        UniformSetter::Float(UniformWidth::Four),
        false,
        UniformInput::Scalar([0.0; 4]),
    );
    assert!(core.repeated_draw_vertex(false, numbers).is_none());
    arm(&mut core);
    core.record_error(INVALID_OPERATION);
    assert!(core.repeated_draw_vertex(false, numbers).is_none());
    arm(&mut core);
    core.finish_draw_reply();
    assert!(core.repeated_draw_vertex(false, numbers).is_none());
    core.begin_draw_reply();
    arm(&mut core);
    core.render_invoke("useProgram", &[h(program)]);
    assert!(core.repeated_draw_vertex(false, numbers).is_none());
    arm(&mut core);
    core.delete_buffer(Some(buffer));
    assert!(core.repeated_draw_vertex(false, numbers).is_none());
    assert!(core
        .plan_draw(false, numbers, None, None, &mut Vec::new())
        .is_none());
    core.mark_lost();
    assert!(core.repeated_draw_vertex(false, numbers).is_none());
}

#[test]
fn varying_array_repeat_uses_the_current_logical_vertex_bound() {
    let (mut core, program, _, _, _, _) = scene();
    let anchor = [4.0, 0.0, 3.0, 0.0];
    let tail = [4.0, 3.0, 3.0, 0.0];
    let plan =
        |core: &mut ContextCore, args| core.plan_draw(false, args, None, None, &mut Vec::new());
    let arm = |core: &mut ContextCore| {
        let draw = plan(core, anchor).unwrap();
        core.arm_repeat_draw(false, anchor, &draw.snapshot);
    };
    core.buffer_data_bytes(ARRAY_BUFFER, &[0; 48], STATIC_DRAW);
    core.begin_draw_reply();
    for (args, error) in [
        ([4.0, 4.0, 3.0, 0.0], INVALID_OPERATION),
        ([4.0, -1.0, 3.0, 0.0], INVALID_VALUE),
        ([4.0, 0.0, -1.0, 0.0], INVALID_VALUE),
        ([4.0, i32::MAX as f64, 2.0, 0.0], INVALID_OPERATION),
        ([4.0, i32::MAX as f64, 0.0, 0.0], NO_ERROR),
        ([7.0, -1.0, 3.0, 0.0], INVALID_ENUM),
    ] {
        arm(&mut core);
        let repeated = core.repeated_draw_range(false, tail).unwrap();
        assert_eq!((repeated.first, repeated.count), (3, 3));
        assert!(!repeated.vertex_changed);
        assert!(core.repeated_draw_vertex(false, tail).is_none());
        assert!(core.repeated_draw_range(false, args).is_none());
        assert!(plan(&mut core, args).is_none());
        assert_eq!(core.get_error(), error);
    }
    arm(&mut core);
    let lines = [1.0, 0.0, 2.0, 0.0];
    assert!(core.repeated_draw_range(false, lines).is_none());
    let draw = plan(&mut core, lines).unwrap();
    core.arm_repeat_draw(false, lines, &draw.snapshot);
    assert!(core
        .repeated_draw_range(false, [1.0, 2.0, 4.0, 0.0])
        .is_some());

    arm(&mut core);
    core.buffer_data_bytes(ARRAY_BUFFER, &[0; 24], STATIC_DRAW);
    assert!(core.repeated_draw_range(false, tail).is_none());
    arm(&mut core);
    assert!(core.repeated_draw_range(false, tail).is_none());
    assert!(plan(&mut core, tail).is_none());
    assert_eq!(core.get_error(), INVALID_OPERATION);

    core.render_invoke("enableVertexArrayObjects", &[]);
    let vao = handle(core.render_invoke("createVertexArrayOES", &[]));
    arm(&mut core);
    core.render_invoke("bindVertexArrayOES", &[h(vao)]);
    assert!(core.repeated_draw_range(false, tail).is_none());
    // This VAO uses a constant input, so the previous buffer limit must
    // not leak into its new proof.
    arm(&mut core);
    assert!(core.repeated_draw_range(false, tail).is_some());
    assert!(core
        .repeated_draw_range(false, [4.0, i32::MAX as f64, 2.0, 0.0])
        .is_none());
    link(&mut core, program, 99, true);
    assert!(core.repeated_draw_range(false, tail).is_none());
}

#[test]
fn float_word_fast_paths_preserve_stage_layout_and_query_bits() {
    let (mut core, program, _, _, _, _) = scene();
    let Reply::Link(request) = core.prepare_link(Some(program)) else {
        panic!("expected link");
    };
    let mut layout = layout();
    layout.vertex_bytes = 144;
    layout.fragment_bytes = 144;
    layout.uniforms = [
        (0x1406, 0, 0),
        (0x8b51, 4, 0),
        (0x8b5b, 16, 16),
        (0x8b5c, 64, 16),
    ]
    .into_iter()
    .enumerate()
    .map(|(i, (ty, offset, matrix_stride))| UniformInfo {
        active: ActiveInfo {
            name: format!("u_{i}"),
            size: 1,
            ty,
        },
        vertex_offset: Some(offset),
        fragment_offset: Some(offset + 16),
        array_stride: 0,
        matrix_stride,
    })
    .collect();
    assert!(core.commit_link(
        program,
        request.request_id,
        LinkOutcome {
            artifact_id: 4,
            success: true,
            log: String::new(),
            layout,
        }
    ));
    let loc = |core: &mut ContextCore, i: usize| {
        handle(core.render_invoke("getUniformLocation", &[h(program), s(&format!("u_{i}"))]))
    };
    let scalar = loc(&mut core, 0);
    core.set_uniform_typed(
        Some(scalar),
        UniformSetter::Float(UniformWidth::One),
        false,
        UniformInput::Scalar([-0.0; 4]),
    );
    let words = [0x7fa1_2345_u32, 0x8000_0000, 0xff80_0000, 0x3f80_0000];
    let words: [[u8; 4]; 16] = std::array::from_fn(|i| words[i % 4].to_le_bytes());
    let checked = [0x7fe1_2345, 0x8000_0000, 0xff80_0000, 0x3f80_0000];
    for (i, setter, len) in [
        (1, UniformSetter::FloatList(UniformWidth::Three), 3),
        (2, UniformSetter::Matrix3, 9),
        (3, UniformSetter::Matrix4, 16),
    ] {
        let location = loc(&mut core, i);
        core.set_uniform_typed(
            Some(location),
            setter,
            false,
            UniformInput::ListWords(&words[..len]),
        );
        let Reply::Floats(values) = core.render_invoke("getUniform", &[h(program), h(location)])
        else {
            panic!("expected query values");
        };
        assert_eq!(
            values.iter().map(|v| v.to_bits()).collect::<Vec<_>>(),
            (0..len).map(|i| checked[i % 4]).collect::<Vec<_>>()
        );
    }
    assert_eq!(core.get_error(), NO_ERROR);
    let draw = draw(&mut core);
    for (stage, base) in [(draw.vertex_uniforms, 0), (draw.fragment_uniforms, 16)] {
        let at = |n: usize| u32::from_le_bytes(stage[base + n..base + n + 4].try_into().unwrap());
        assert_eq!(at(0), 0x8000_0000);
        for (i, word) in checked[..3].iter().enumerate() {
            assert_eq!(at(4 + 4 * i), *word);
        }
        for i in 0..9 {
            assert_eq!(at(16 + 16 * (i / 3) + 4 * (i % 3)), checked[i % 4]);
        }
        for i in 0..3 {
            assert_eq!(at(28 + 16 * i), 0);
        }
        for i in 0..16 {
            assert_eq!(at(64 + 4 * i), checked[i % 4]);
        }
    }
}
