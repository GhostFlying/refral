use super::*;

impl From<TextureVersion> for RfTextureVersion {
    fn from(v: TextureVersion) -> Self {
        Self {
            texture: v.texture.into(),
            storage_generation: v.storage_generation,
            content_version: v.content_version,
            image_target: v.image_target,
            level: v.level,
        }
    }
}

#[derive(Default)]
pub(super) struct Sampled {
    pub signature: SampledTextureSignature,
    pub previous: Vec<TextureBinding>,
    images: Vec<RfTextureVersion>,
    bindings: Vec<RfSampledTexture>,
}

impl Sampled {
    pub fn resolve(&mut self, bindings: &[TextureBinding]) -> Option<&[RfSampledTexture]> {
        self.images.clear();
        self.bindings.clear();
        let count = bindings.iter().try_fold(0_usize, |count, b| {
            count.checked_add(match &b.images {
                TextureImages::Texture2D(image) => usize::from(image.is_some()),
                TextureImages::Cube(faces) => usize::from(faces.is_some()) * 6,
                TextureImages::MipChain { images, .. } => images.len(),
            })
        })?;
        self.images.try_reserve_exact(count).ok()?;
        self.bindings.try_reserve_exact(bindings.len()).ok()?;
        // Reserve all image space first, so no later push can invalidate an
        // earlier binding's pointer. Both ranges borrow this callback only.
        for b in bindings {
            let (cube, levels, images) = match &b.images {
                TextureImages::Texture2D(image) => (false, 1, image.as_slice()),
                TextureImages::Cube(faces) => (
                    true,
                    1,
                    faces.as_ref().map_or(&[][..], |faces| faces.as_slice()),
                ),
                TextureImages::MipChain {
                    cube,
                    levels,
                    images,
                } => (*cube, *levels, images.as_slice()),
            };
            let start = self.images.len();
            self.images
                .extend(images.iter().copied().map(RfTextureVersion::from));
            self.bindings.push(RfSampledTexture {
                images: self.images[start..].as_ptr(),
                image_count: images.len(),
                cube: cube.into(),
                levels: if images.is_empty() { 0 } else { levels as u32 },
                min_filter: b.parameters.min_filter,
                mag_filter: b.parameters.mag_filter,
                wrap_s: b.parameters.wrap_s,
                wrap_t: b.parameters.wrap_t,
            });
        }
        Some(&self.bindings)
    }
}

impl RfContext {
    fn resource_record(&self, op: &ResourceOperation) -> RfResourceOp {
        let mut out = RfResourceOp::default();
        match op {
            ResourceOperation::DefineTexture {
                texel_format,
                version,
                width,
                height,
                data,
            } => {
                out.kind = DEFINE_TEXTURE;
                out.texel_format = match texel_format {
                    TexelFormat::Unorm8 => UNORM8,
                    TexelFormat::Float32 => FLOAT32,
                    TexelFormat::Srgb8 => SRGB8,
                };
                out.version = (*version).into();
                out.width = *width;
                out.height = *height;
                out.texture_width = *width;
                out.texture_height = *height;
                out.data = data.as_slice().into();
            }
            ResourceOperation::UpdateTexture {
                version,
                previous,
                x,
                y,
                width,
                height,
                data,
            } => {
                out.kind = UPDATE_TEXTURE;
                out.version = (*version).into();
                out.previous = (*previous).into();
                out.x = *x;
                out.y = *y;
                out.width = *width;
                out.height = *height;
                out.data = data.as_slice().into();
            }
            ResourceOperation::GenerateTextureMip {
                version,
                source,
                width,
                height,
            } => {
                out.kind = GENERATE_TEXTURE_MIP;
                out.version = (*version).into();
                out.previous = (*source).into();
                out.width = *width;
                out.height = *height;
                out.texture_width = *width;
                out.texture_height = *height;
            }
            ResourceOperation::CopyTexture {
                version,
                previous,
                width,
                height,
                copy,
            } => {
                out.kind = COPY_TEXTURE;
                out.version = (*version).into();
                out.previous = previous.map_or_else(RfTextureVersion::default, Into::into);
                out.source = self.target(copy.source);
                out.source_x = copy.source_x;
                out.source_y = copy.source_y;
                out.x = copy.x;
                out.y = copy.y;
                out.width = copy.width;
                out.height = copy.height;
                out.texture_width = *width;
                out.texture_height = *height;
                out.format = copy.format;
                out.ty = copy.ty;
            }
            ResourceOperation::WriteTexture { version, previous } => {
                out.kind = WRITE_TEXTURE;
                out.version = (*version).into();
                out.previous = (*previous).into();
            }
            ResourceOperation::RetireTexture { version } => {
                out.kind = RETIRE_TEXTURE;
                out.version = (*version).into();
            }
            ResourceOperation::RetireRenderbuffer {
                renderbuffer,
                storage_generation,
            } => {
                out.kind = RETIRE_RENDERBUFFER;
                out.version.texture = (*renderbuffer).into();
                out.version.storage_generation = *storage_generation;
            }
        }
        out
    }

    pub(super) fn publish_resources(&mut self, operations: &[ResourceOperation]) -> u32 {
        for operation in operations {
            let record = self.resource_record(operation);
            let status = unsafe { self.exec.publish_resource.unwrap()(self.exec.host, &record) };
            if status != OK {
                // The semantic operation is already committed. If the host
                // declines or partially publishes it, no future draw may
                // observe inconsistent logical and concrete storage.
                return DEVICE_FAILED;
            }
        }
        OK
    }

    pub(super) fn publish_writes(&mut self, operations: &[ResourceOperation]) -> u32 {
        let status = self.publish_resources(operations);
        if status != OK {
            self.core.rollback_resource_writes(operations);
        }
        status
    }

    pub(super) fn publish_reply(&mut self, reply: Reply, out: Output) -> u32 {
        let (before, after) = self.core.take_resource_operations();
        let status = self.publish_resources(&before);
        if status != OK {
            self.core.rollback_resource_writes(&after);
            return self.status(status);
        }
        if let Reply::Clear(plan) = reply {
            self.invalidate_adjacency();
            let status = self.clear(plan);
            if status != OK {
                self.core.rollback_resource_writes(&after);
                return self.status(status);
            }
        } else {
            let status = out.reply(reply);
            if status != OK {
                return status;
            }
        }
        let status = self.publish_writes(&after);
        self.status(status)
    }
}

impl RfValue {
    /// No JS or host callback may mutate this span until the core has
    /// consumed it. Callers only provide validated, non-shared backing.
    pub(super) unsafe fn pixel_source<'a>(self) -> Option<TextureUploadSource<'a>> {
        if self.tag == NULL {
            return Some(TextureUploadSource::Null);
        }
        if self.tag != PIXELS || self.aux & !15 != 0 {
            return None;
        }
        let bytes = unsafe { view(self.data.cast(), self.len)? };
        let view = match self.aux & 3 {
            0 => PixelView::U8,
            1 => PixelView::U16,
            2 => PixelView::F32,
            _ => PixelView::Other,
        };
        Some(if self.aux & PIXEL_DOM != 0 {
            TextureUploadSource::Dom(bytes, view, self.aux & PIXEL_DOM_CONVERTED != 0)
        } else {
            TextureUploadSource::Typed(bytes, view)
        })
    }
}
