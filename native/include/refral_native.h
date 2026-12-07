#ifndef REFRAL_NATIVE_H_
#define REFRAL_NATIVE_H_

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Private thread-confined ABI. No callback may reenter Rust or call user JS.
 * Pointer/length ranges are borrowed for the duration of the immediate call.
 * A zero length permits a null pointer. The caller owns every output range. */
typedef struct RfContext RfContext;
typedef uint32_t RfStatus;
enum {
  RF_OK,
  RF_UNSUPPORTED,
  RF_DEVICE_FAILED,
  RF_INVALID_ABI,
  RF_OUT_OF_MEMORY
};
enum {
  RF_NULL,
  RF_NUMBER,
  RF_BOOL,
  RF_HANDLE,
  RF_UTF16,
  RF_UTF8,
  RF_F32,
  RF_I32,
  RF_BYTES,
  RF_LIST,
  RF_ACTIVE,
  RF_COMPILE,
  RF_LINK,
  RF_READ_PLAN,
  RF_BOOL_LIST,
  RF_PRECISION,
  RF_BUFFER_SNAPSHOT,
  RF_PIXELS
};
/* RF_PIXELS: data/len is a byte span, including zero-length typed views. */
enum {
  RF_PIXEL_U8, RF_PIXEL_U16, RF_PIXEL_F32, RF_PIXEL_OTHER,
  RF_PIXEL_DOM = 4, RF_PIXEL_DOM_CONVERTED = 8
};
enum { RF_BREAK, RF_FLUSH, RF_FINISH, RF_DISCARD, RF_RESIZE };
enum {
  RF_SCISSOR = 1,
  RF_DEPTH_TEST = 2,
  RF_DEPTH_WRITE = 4,
  RF_BLEND = 8,
  RF_CULL = 16,
  RF_POLYGON_OFFSET = 32,
  RF_STENCIL = 64,
  RF_DEPTH_CLAMP = 128
};

typedef struct {
  const uint8_t* data;
  size_t len;
} RfBytes;
typedef struct {
  uint32_t kind, context_id, slot, generation;
} RfHandle;
typedef struct {
  uint32_t tag, aux;
  double number;
  RfHandle handle;
  /* UTF16/F32/I32/LIST spans count elements, not bytes. */
  const void* data;
  size_t len;
} RfValue;
typedef void (*RfReplyFn)(void*, const RfValue*);
typedef struct {
  RfHandle handle;
  uint64_t storage_generation, content_version;
  RfBytes bytes;
} RfBuffer;
typedef struct {
  RfBuffer buffer;
  size_t offset;
  uint32_t location, shader_type, size, type, normalized, stride;
  float constant[4];
} RfAttribute;
typedef struct {
  uint32_t func;
  int32_t reference;
  uint32_t compare_mask, write_mask, fail, depth_fail, pass;
} RfStencilFace;
typedef struct {
  int32_t viewport[4], scissor[4];
  uint32_t flags, color_mask, depth_func, cull_face, front_face;
  float depth_range[2], blend_color[4];
  uint32_t blend_src_rgb, blend_dst_rgb, blend_src_alpha, blend_dst_alpha;
  uint32_t blend_equation_rgb, blend_equation_alpha;
  float polygon_offset_factor, polygon_offset_units, polygon_offset_clamp;
  RfStencilFace stencil_front, stencil_back;
} RfRaster;
typedef struct {
  RfHandle texture;
  uint64_t storage_generation, content_version;
  uint32_t image_target, level;
} RfTextureVersion;
typedef struct {
  RfHandle renderbuffer;
  uint64_t storage_generation;
  uint32_t format;
} RfRenderbufferAttachment;
typedef struct {
  uint32_t width, height, is_default, has_depth, opaque, has_stencil;
  /* Absent images/attachments carry a zero handle. */
  RfTextureVersion color;
  RfRenderbufferAttachment color_renderbuffer, depth_stencil;
} RfTarget;
typedef struct {
  /* Missing/incomplete images use an empty span and keep their sampler kind. */
  const RfTextureVersion* images;
  size_t image_count;
  uint32_t cube, levels, min_filter, mag_filter, wrap_s, wrap_t;
} RfSampledTexture;
enum {
  RF_DEFINE_TEXTURE,
  RF_UPDATE_TEXTURE,
  RF_GENERATE_TEXTURE_MIP,
  RF_COPY_TEXTURE,
  RF_WRITE_TEXTURE,
  RF_RETIRE_TEXTURE,
  RF_RETIRE_RENDERBUFFER
};
enum { RF_UNORM8, RF_FLOAT32, RF_SRGB8 };
typedef struct {
  uint32_t kind, texel_format;
  /* Mip generation uses previous as its source image. A copy without
   * previous storage uses a zero handle. Renderbuffer retirement uses
   * version.texture as its renderbuffer handle and the storage generation. */
  RfTextureVersion version, previous;
  RfTarget source;
  int32_t source_x, source_y;
  uint32_t x, y, width, height, texture_width, texture_height, format, type;
  RfBytes data;
} RfResourceOp;
typedef struct {
  RfRaster raster;
  RfTarget target;
  RfHandle program;
  uint64_t link_generation, fragment_version;
  uint32_t artifact, mode, first, count, vertex_count, index_type;
  size_t index_offset;
  RfBuffer index;
  const RfAttribute* attributes;
  size_t attribute_count;
  RfBytes vertex, fragment;
  const RfSampledTexture* sampled;
  size_t sampled_count;
  /* Reuse the preceding accepted plan's resolved sampled group when
   * sampled_previous is set. In that case the sampled span is empty.
   * fragment_adjacent is a reuse hint; both uniform slices remain valid. */
  /* geometry_adjacent is a hint. Descriptors and bytes still cover the
   * entire logical storage, so an executor can extend its packed prefix. */
  uint32_t sampled_previous, fragment_adjacent, geometry_adjacent;
} RfDrawPlan;
typedef struct {
  uint32_t first, count;
  RfBytes vertex;
  uint32_t vertex_changed;
} RfRepeatDraw;
typedef struct {
  RfRaster raster;
  RfTarget target;
  uint32_t mask;
  float color[4], depth;
  uint32_t stencil;
} RfClearPlan;
typedef struct {
  RfTarget target;
  uint32_t x, y, width, height;
  uint64_t destination_offset, destination_stride, required_bytes;
} RfReadPlan;
typedef struct {
  RfBytes name;
  uint32_t type, size, location;
  uint64_t vertex_offset, fragment_offset, array_stride, matrix_stride;
} RfVariable;
typedef struct {
  const RfVariable *attributes, *uniforms;
  size_t attribute_count, uniform_count;
  size_t vertex_bytes, fragment_bytes;
  const RfVariable* samplers;
  size_t sampler_count;
} RfLayout;

typedef struct {
  uint32_t abi_version, struct_bytes;
  void* host;
  RfStatus (*accept_draw)(void*, const RfDrawPlan*);
  /* Repeat borrows the current V row (even if unchanged). Indexed repeats
   * retain the template's exact operands; array repeats may vary first/count.
   * Return RF_UNSUPPORTED without consuming a draw to request a full plan. */
  RfStatus (*accept_repeat)(void*, const RfRepeatDraw*);
  RfStatus (*accept_clear)(void*, const RfClearPlan*);
  RfStatus (*barrier)(void*, uint32_t);
  RfStatus (*read)(void*, const RfReadPlan*, uint8_t*, size_t);
  RfStatus (*publish_resource)(void*, const RfResourceOp*);
} RfExecutorV1;
typedef struct {
  uint32_t context_id, width, height, alpha, depth, attribute_limit;
  uint32_t texture_dimension, float32_filterable;
  uint64_t buffer_limit;
  uint32_t stencil, depth_clip_control;
} RfContextOptions;

uint32_t rf_native_abi_version(void);
/* Ordered list of ABI sizes/offsets for the C++ startup assertion. */
size_t rf_native_layout(uint32_t*, size_t);
RfContext* rf_native_create(const RfContextOptions*, const RfExecutorV1*);
void rf_native_drop(RfContext*);
RfStatus rf_native_invoke(RfContext*, RfBytes, const RfValue*, size_t,
                          RfReplyFn, void*);
/* ABI 7 little-endian FIFO. Borrowed writable slab; VAO replies are in place. */
RfStatus rf_native_drain_batch(RfContext*, uint8_t*, size_t);
RfStatus rf_native_commit(RfContext*, uint32_t link, RfHandle, uint32_t request,
                          uint32_t artifact, uint32_t success, RfBytes log,
                          const RfLayout*, RfReplyFn, void*);
RfStatus rf_native_uniform1f(RfContext*, RfHandle, double);
RfStatus rf_native_uniform1i(RfContext*, RfHandle, int32_t);
RfStatus rf_native_uniform3fv(RfContext*, RfHandle, const float*);
RfStatus rf_native_uniform4fv(RfContext*, RfHandle, const float*, size_t);
RfStatus rf_native_uniform_matrix3fv(RfContext*, RfHandle, uint32_t transpose,
                                     const float*, size_t);
RfStatus rf_native_uniform_matrix4fv(RfContext*, RfHandle, uint32_t transpose,
                                     const float*, size_t);
RfStatus rf_native_buffer_sub_data(RfContext*, uint32_t target, double offset,
                                  RfBytes);
RfStatus rf_native_tex_image_2d(RfContext*, uint32_t target, int32_t level,
                               uint32_t internal_format, int32_t width,
                               int32_t height, int32_t border, uint32_t format,
                               uint32_t type, RfValue pixels);
RfStatus rf_native_tex_sub_image_2d(RfContext*, uint32_t target, int32_t level,
                                   int32_t x, int32_t y, int32_t width,
                                   int32_t height, uint32_t format,
                                   uint32_t type, RfValue pixels);
RfStatus rf_native_draw_arrays(RfContext*, uint32_t, int32_t, int32_t);
RfStatus rf_native_draw_elements(RfContext*, uint32_t, int32_t, uint32_t,
                                 double);
RfStatus rf_native_read_default(RfContext*, uint32_t x, uint32_t y,
                                uint32_t width, uint32_t height,
                                uint8_t*, size_t);
RfStatus rf_native_read(RfContext*, uint32_t, uint32_t, uint32_t, uint32_t,
                        uint8_t*, size_t);
RfStatus rf_native_resize(RfContext*, uint32_t, uint32_t);

#ifdef __cplusplus
}
#endif
#endif
