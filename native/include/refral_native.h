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
  RF_BUFFER_SNAPSHOT
};
enum { RF_BREAK, RF_FLUSH, RF_FINISH, RF_DISCARD };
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
  int32_t viewport[4], scissor[4];
  uint32_t flags, color_mask, depth_func, cull_face, front_face;
  float depth_range[2], blend_color[4];
  uint32_t blend_src_rgb, blend_dst_rgb, blend_src_alpha, blend_dst_alpha;
  uint32_t blend_equation_rgb, blend_equation_alpha;
  float polygon_offset_factor, polygon_offset_units;
} RfRaster;
typedef struct {
  uint32_t width, height, is_default, has_depth, opaque;
} RfTarget;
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
} RfDrawPlan;
typedef struct {
  RfRaster raster;
  RfTarget target;
  uint32_t mask;
  float color[4], depth;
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
} RfLayout;

typedef struct {
  uint32_t abi_version, struct_bytes;
  void* host;
  RfStatus (*accept_draw)(void*, const RfDrawPlan*);
  /* Repeat borrows a V row. The prior template and F row are already owned by
   * the executor. It must also work when executing every row ordinarily. */
  RfStatus (*accept_repeat)(void*, RfBytes);
  RfStatus (*accept_clear)(void*, const RfClearPlan*);
  RfStatus (*barrier)(void*, uint32_t);
  RfStatus (*read)(void*, const RfReadPlan*, uint8_t*, size_t);
} RfExecutorV1;
typedef struct {
  uint32_t context_id, width, height, alpha, depth, attribute_limit;
  uint64_t buffer_limit;
} RfContextOptions;

uint32_t rf_native_abi_version(void);
/* Ordered list of ABI sizes/offsets for the C++ startup assertion. */
size_t rf_native_layout(uint32_t*, size_t);
RfContext* rf_native_create(const RfContextOptions*, const RfExecutorV1*);
void rf_native_drop(RfContext*);
RfStatus rf_native_invoke(RfContext*, RfBytes, const RfValue*, size_t,
                          RfReplyFn, void*);
RfStatus rf_native_commit(RfContext*, uint32_t link, RfHandle, uint32_t request,
                          uint32_t artifact, uint32_t success, RfBytes log,
                          const RfLayout*, RfReplyFn, void*);
RfStatus rf_native_uniform1f(RfContext*, RfHandle, double);
RfStatus rf_native_uniform3fv(RfContext*, RfHandle, const float*);
RfStatus rf_native_draw_arrays(RfContext*, uint32_t, int32_t, int32_t);
RfStatus rf_native_draw_elements(RfContext*, uint32_t, int32_t, uint32_t,
                                 double);
RfStatus rf_native_read(RfContext*, uint32_t, uint32_t, uint32_t, uint32_t,
                        uint8_t*, size_t);
RfStatus rf_native_resize(RfContext*, uint32_t, uint32_t);

#ifdef __cplusplus
}
#endif
#endif
