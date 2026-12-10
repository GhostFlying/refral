#include <node.h>
#include <v8.h>
#ifdef REFRAL_V8_FAST_API
#include <v8-fast-api-calls.h>
#endif

#include <array>
#include <cstring>
#include <memory>
#include <stdexcept>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include "host.h"
#include "image-codec.h"

namespace refral {
namespace {
using namespace v8;
using Call = FunctionCallbackInfo<Value>;

#ifdef REFRAL_V8_FAST_API
enum HotSite { kOneF, kOneI, kThree, kFour, kMat3, kMat4, kArrays, kElements };
constexpr std::array<const char*, 8> kHotNames = {
    "uniform1f",        "uniform1i",        "uniform3fv", "uniform4fv",
    "uniformMatrix3fv", "uniformMatrix4fv", "drawArrays", "drawElements"};
#endif

Local<String> Key(Isolate* isolate, const char* key) {
  return String::NewFromUtf8(isolate, key, NewStringType::kInternalized)
      .ToLocalChecked();
}
Local<String> Strings(Isolate* isolate, const char* text, size_t size) {
  if (!size) return String::Empty(isolate);
  if (size > INT32_MAX)
    throw std::length_error("native string exceeds V8 limits");
  Local<String> out;
  if (!String::NewFromUtf8(isolate, text, NewStringType::kNormal, size)
           .ToLocal(&out))
    throw std::runtime_error("could not create native string");
  return out;
}
void Set(Isolate* i, Local<Object> o, const char* name, Local<Value> v) {
  if (!o->CreateDataProperty(i->GetCurrentContext(), Key(i, name), v)
           .FromMaybe(false))
    throw std::runtime_error("could not write native result");
}
Local<Value> Get(Isolate* i, Local<Value> o, const char* name) {
  Local<Value> value;
  if (!o->IsObject() || !o.As<Object>()
                             ->Get(i->GetCurrentContext(), Key(i, name))
                             .ToLocal(&value))
    throw std::invalid_argument("invalid native argument object");
  return value;
}
std::string Utf8(Isolate* i, Local<Value> value) {
  if (!value->IsString())
    throw std::invalid_argument("expected a native string");
  String::Utf8Value bytes(i, value);
  return std::string(*bytes ? *bytes : "", bytes.length());
}
uint32_t Uint(Local<Value> value) {
  if (!value->IsUint32())
    throw std::invalid_argument("expected a normalized u32");
  return value.As<Uint32>()->Value();
}
int32_t Int(Local<Value> value) {
  if (!value->IsInt32())
    throw std::invalid_argument("expected a normalized i32");
  return value.As<Int32>()->Value();
}
double Num(Local<Value> value) {
  if (!value->IsNumber())
    throw std::invalid_argument("expected a normalized number");
  return value.As<Number>()->Value();
}
bool Bool(Local<Value> value) {
  if (!value->IsBoolean())
    throw std::invalid_argument("expected a normalized boolean");
  return value.As<Boolean>()->Value();
}
RfBytes Bytes(const std::string& s) {
  return {reinterpret_cast<const uint8_t*>(s.data()), s.size()};
}
const char* Kind(uint32_t tag) {
  constexpr const char* names[] = {"",
                                   "buffer",
                                   "shader",
                                   "program",
                                   "uniform-location",
                                   "texture",
                                   "renderbuffer",
                                   "framebuffer",
                                   "vertex-array"};
  if (tag >= std::size(names))
    throw std::invalid_argument("invalid native handle kind");
  return names[tag];
}
RfHandle ReadHandle(Isolate* i, Local<Value> v) {
  if (v->IsNullOrUndefined()) return {};
  const auto kind = Get(i, v, "kind");
  for (uint32_t tag = 1; tag <= 8; ++tag) {
    if (kind->StrictEquals(Key(i, Kind(tag))))
      return {tag, Uint(Get(i, v, "contextId")), Uint(Get(i, v, "slot")),
              Uint(Get(i, v, "generation"))};
  }
  throw std::invalid_argument("invalid native handle");
}
Local<Value> WriteHandle(Isolate* i, RfHandle h) {
  if (!h.kind) return Null(i);
  auto object = Object::New(i);
  Set(i, object, "kind", Key(i, Kind(h.kind)));
  Set(i, object, "contextId", Integer::NewFromUnsigned(i, h.context_id));
  Set(i, object, "slot", Integer::NewFromUnsigned(i, h.slot));
  Set(i, object, "generation", Integer::NewFromUnsigned(i, h.generation));
  return object;
}
Local<Value> Binary(Isolate* i, const void* data, size_t count, uint32_t tag) {
  const size_t bytes = count * (tag == RF_BYTES ? 1 : 4);
  auto ab = ArrayBuffer::New(i, bytes);
  if (bytes) std::memcpy(ab->GetBackingStore()->Data(), data, bytes);
  if (tag == RF_BYTES) return Uint8Array::New(ab, 0, count);
  if (tag == RF_F32) return Float32Array::New(ab, 0, count);
  return Int32Array::New(ab, 0, count);
}
Local<Value> Decode(Isolate* i, const RfValue& v) {
  switch (v.tag) {
    case RF_NULL:
      return Null(i);
    case RF_BOOL:
    case RF_PRECISION:
      return Boolean::New(i, v.number != 0);
    case RF_NUMBER:
      return Number::New(i, v.number);
    case RF_HANDLE:
      return WriteHandle(i, v.handle);
    case RF_UTF16: {
      if (!v.len) return String::Empty(i);
      Local<String> out;
      if (v.len > INT32_MAX ||
          !String::NewFromTwoByte(i, static_cast<const uint16_t*>(v.data),
                                  NewStringType::kNormal, v.len)
               .ToLocal(&out))
        throw std::runtime_error("could not create UTF-16 result");
      return out;
    }
    case RF_UTF8:
      return Strings(i, static_cast<const char*>(v.data), v.len);
    case RF_BYTES:
    case RF_F32:
    case RF_I32:
      return Binary(i, v.data, v.len, v.tag);
    case RF_ACTIVE: {
      const auto* values = static_cast<const RfValue*>(v.data);
      auto obj = Object::New(i);
      Set(i, obj, "name", Decode(i, values[0]));
      Set(i, obj, "size", Decode(i, values[1]));
      Set(i, obj, "type", Decode(i, values[2]));
      return obj;
    }
    case RF_LIST:
    case RF_BOOL_LIST:
    case RF_COMPILE:
    case RF_LINK:
    case RF_READ_PLAN:
    case RF_BUFFER_SNAPSHOT: {
      if (v.len > INT32_MAX)
        throw std::length_error("native list exceeds V8 limits");
      auto a = Array::New(i, static_cast<int>(v.len));
      const auto* values = static_cast<const RfValue*>(v.data);
      for (size_t j = 0; j < v.len; ++j) {
        if (!a->CreateDataProperty(i->GetCurrentContext(), j,
                                   Decode(i, values[j]))
                 .FromMaybe(false))
          throw std::runtime_error("could not write native result element");
      }
      return a;
    }
    default:
      throw std::runtime_error("unknown Rust native result");
  }
}
struct Result {
  Isolate* isolate;
  Local<Value> value;
  bool error = false;
  static void Receive(void* raw, const RfValue* value) noexcept {
    auto& r = *static_cast<Result*>(raw);
    try {
      r.value = Decode(r.isolate, *value);
    } catch (...) {
      r.error = true;
    }
  }
};
struct ViewData {
  const uint8_t* data = nullptr;
  size_t bytes = 0;
};
Local<ArrayBufferView> CheckedView(Local<Value> value,
                                   Local<ArrayBuffer>& storage) {
  if (!value->IsArrayBufferView())
    throw std::invalid_argument("expected a native typed array");
  auto view = value.As<ArrayBufferView>();
  // Buffer() can return shared storage despite its Local<ArrayBuffer> type.
  storage = view->Buffer();
  if (storage->IsSharedArrayBuffer() || storage->IsResizableByUserJavaScript() ||
      storage->WasDetached())
    throw std::invalid_argument(
        "native calls require attached, fixed, non-shared storage");
  return view;
}
ViewData ViewBytes(Local<ArrayBufferView> view, const void* data, size_t size) {
  const size_t offset = view->ByteOffset(), bytes = view->ByteLength();
  if (offset > size || bytes > size - offset || (bytes && !data))
    throw std::invalid_argument("native view exceeds its backing storage");
  return {data ? static_cast<const uint8_t*>(data) + offset : nullptr, bytes};
}
ViewData ReadView(Local<Value> value) {
  Local<ArrayBuffer> storage;
  const auto view = CheckedView(value, storage);
  // The Local roots the ArrayBuffer for this callback. Fixed readers do not
  // run JS between extraction and synchronous consumption.
  return ViewBytes(view, storage->Data(), storage->ByteLength());
}
struct Argument {
  std::shared_ptr<BackingStore> backing;
  std::vector<uint16_t> text;
  void Convert(Isolate* i, Local<Value> v, RfValue& out) {
    if (v->IsNullOrUndefined()) return;
    if (v->IsNumber()) {
      out.tag = RF_NUMBER;
      out.number = Num(v);
      return;
    }
    if (v->IsBoolean()) {
      out.tag = RF_BOOL;
      out.number = Bool(v);
      return;
    }
    if (v->IsString()) {
      auto s = v.As<String>();
      text.resize(s->Length());
      if (!text.empty()) s->WriteV2(i, 0, text.size(), text.data());
      out.tag = RF_UTF16;
      out.data = text.data();
      out.len = text.size();
      return;
    }
    if (v->IsArrayBufferView()) {
      // A later generic operand can reenter JS and detach this buffer.
      Local<ArrayBuffer> storage;
      const auto array = CheckedView(v, storage);
      backing = storage->GetBackingStore();
      const auto view = ViewBytes(array, backing->Data(), backing->ByteLength());
      out.data = view.data;
      if (v->IsFloat32Array() || v->IsInt32Array()) {
        out.tag = v->IsFloat32Array() ? RF_F32 : RF_I32;
        out.len = view.bytes / 4;
      } else {
        out.tag = RF_BYTES;
        out.len = view.bytes;
      }
      return;
    }
    out.tag = RF_HANDLE;
    out.handle = ReadHandle(i, v);
  }
};

struct Context;
struct Environment {
  explicit Environment(Isolate* i) : isolate(i) {}
  Isolate* isolate;
  Global<FunctionTemplate> type;
  std::shared_ptr<Device> device;
  uint32_t device_generation = 0;
  std::unordered_map<uint32_t, std::weak_ptr<Device>> devices;
  std::unordered_set<Context*> contexts;
  static void Cleanup(void*);
};
struct Context {
  Environment& env;
  std::shared_ptr<Device> device;
  std::unique_ptr<Host> host;
  std::unique_ptr<RfContext, decltype(&rf_native_drop)> rust{nullptr,
                                                             rf_native_drop};
  Global<Object> handle;
  Global<ArrayBuffer> batch;
  uint8_t* batch_data = nullptr;
  size_t batch_length = 0;
  bool disposed = false;
#ifdef REFRAL_V8_FAST_API
  bool audit_bindings;
  std::array<std::array<uint64_t, 2>, kHotNames.size()> binding_calls{};
#endif

  Context(Environment& e, const RfContextOptions& o, Host::Config config)
      : env(e),
        device(e.device),
        host(std::make_unique<Host>(*device, config))
#ifdef REFRAL_V8_FAST_API
        ,
        audit_bindings(config.audit)
#endif
  {
    auto executor = host->Executor();
    rust.reset(rf_native_create(&o, &executor));
    if (!rust)
      throw std::invalid_argument("native context configuration rejected");
  }
  ~Context() {
    handle.Reset();
    env.contexts.erase(this);
  }
  static void Collect(const WeakCallbackInfo<Context>& weak) {
    delete weak.GetParameter();
  }
};
void Environment::Cleanup(void* raw) {
  auto* e = static_cast<Environment*>(raw);
  HandleScope handles(e->isolate);
  while (!e->contexts.empty()) {
    auto* context = *e->contexts.begin();
    context->handle.Get(e->isolate)->SetInternalField(0, Undefined(e->isolate));
    delete context;
  }
  e->type.Reset();
  delete e;
}

void Throw(Isolate* i, const char* what, bool type = false) {
  auto message = String::NewFromUtf8(i, what).ToLocalChecked();
  i->ThrowException(type ? Exception::TypeError(message)
                         : Exception::Error(message));
}
template <class F>
void Guard(const Call& args, F f) noexcept {
  auto* i = args.GetIsolate();
  TryCatch caught(i);
  try {
    f(i);
  } catch (const std::invalid_argument& e) {
    if (!caught.HasCaught()) Throw(i, e.what(), true);
  } catch (const std::exception& e) {
    if (!caught.HasCaught()) Throw(i, e.what());
  } catch (...) {
    if (!caught.HasCaught()) Throw(i, "native Refral operation failed");
  }
  if (caught.HasCaught()) caught.ReThrow();
}
// Fixed entry points accept only numbers or a validated typed array. No
// property gets, coercion, or other observable V8 work can run inside them.
template <class F>
void GuardFixed(const Call& args, F f) noexcept {
  auto* i = args.GetIsolate();
  try {
    f();
  } catch (const std::invalid_argument& e) {
    Throw(i, e.what(), true);
  } catch (const std::exception& e) {
    Throw(i, e.what());
  } catch (...) {
    Throw(i, "native Refral operation failed");
  }
}
Context& ContextReceiver(Local<Object> receiver) {
  // The signature checks the template, but JS can construct an instance of
  // that template without going through Create. Its slot is still undefined.
  // Only Create can put an External in the slot.
  auto field = receiver->GetInternalField(0).As<Value>();
  if (!field->IsExternal())
    throw std::invalid_argument("invalid native Refral context");
  return *static_cast<Context*>(field.As<External>()->Value());
}
Context& Receiver(const Call& args) {
  return ContextReceiver(args.This());
}
RfContext* Live(Context& c) {
  if (c.disposed || !c.rust)
    throw std::invalid_argument("native Refral context is disposed");
  return c.rust.get();
}
void Check(uint32_t status, Context& c, std::string_view operation) {
  switch (status) {
    case RF_OK:
      return;
    case RF_UNSUPPORTED:
      throw std::runtime_error(std::string(operation) +
                               " is outside the native WebGL1 profile");
    case RF_DEVICE_FAILED:
      if (c.device->Lost()) return;
      throw std::runtime_error(std::string(operation) +
                               ": Dawn execution failed: " +
                               (c.host ? c.host->error() : std::string{}));
    default:
      throw std::runtime_error(std::string(operation) +
                               ": native ABI rejected the operation");
  }
}

void SetBatchBuffer(const Call& args) {
  GuardFixed(args, [&] {
    auto& c = Receiver(args);
    Live(c);
    if (!c.batch.IsEmpty() || !args[0]->IsArrayBuffer())
      throw std::invalid_argument("expected one fixed native command slab");
    auto slab = args[0].As<ArrayBuffer>();
    if (slab->WasDetached() || slab->IsSharedArrayBuffer() ||
        slab->IsResizableByUserJavaScript() || !slab->ByteLength() ||
        !slab->Data())
      throw std::invalid_argument("invalid native command slab");
    c.batch_data = static_cast<uint8_t*>(slab->Data());
    c.batch_length = slab->ByteLength();
    c.batch.Reset(args.GetIsolate(), slab);
  });
}
void DrainBatch(const Call& args) {
  GuardFixed(args, [&] {
    auto& c = Receiver(args);
    auto* rust = Live(c);
    const auto bytes = Uint(args[0]);
    if (c.batch.IsEmpty() || bytes > c.batch_length ||
        c.batch.Get(args.GetIsolate())->WasDetached())
      throw std::invalid_argument("invalid native command drain range");
    // Fixed, non-shared storage is checked at bind time. Only detachment
    // can invalidate the cached pointer, and this callback never enters JS.
    Check(rf_native_drain_batch(rust, c.batch_data, bytes), c, "drainBatch");
  });
}

#ifdef REFRAL_V8_FAST_API
void CountBinding(Context& c, HotSite site, bool fast) {
  if (c.audit_bindings) ++c.binding_calls[site][fast];
}

// V8's signed FunctionTemplate checks the receiver before entering either
// callback. A missing field can't refer to a live native context.
template <HotSite Site, class F>
void FastFixed(Local<Object> receiver, FastApiCallbackOptions& options,
               F perform) noexcept {
  auto* i = options.isolate;
  try {
    HandleScope handles(i);
    if (receiver->InternalFieldCount() != 1)
      throw std::invalid_argument("expected a native Refral context receiver");
    auto& c = ContextReceiver(receiver);
    CountBinding(c, Site, true);
    Check(perform(Live(c)), c, kHotNames[Site]);
  } catch (const std::invalid_argument& e) {
    HandleScope handles(i);
    Throw(i, e.what(), true);
  } catch (const std::exception& e) {
    HandleScope handles(i);
    Throw(i, e.what());
  } catch (...) {
    HandleScope handles(i);
    Throw(i, "native Refral operation failed");
  }
}
#define RF_COUNT_SLOW(c, site) CountBinding(c, site, false)
#else
#define RF_COUNT_SLOW(c, site)
#endif
void Invoke(const Call& args) {
  Guard(args, [&](Isolate* i) {
    auto& c = Receiver(args);
    auto op = Utf8(i, args[0]);
    if (!args[1]->IsArray())
      throw std::invalid_argument("expected native argument vector");
    auto a = args[1].As<Array>();
    constexpr size_t max = 16;
    const auto length = a->Length();
    if (length > max) throw std::invalid_argument("too many native arguments");
    std::array<Argument, max> owning;
    std::array<RfValue, max> values{};
    for (uint32_t j = 0; j < length; ++j) {
      Local<Value> value;
      if (!a->Get(i->GetCurrentContext(), j).ToLocal(&value)) return;
      owning[j].Convert(i, value, values[j]);
    }
    Result r{i, Null(i)};
    Check(rf_native_invoke(Live(c), Bytes(op), values.data(), length,
                           Result::Receive, &r),
          c, op);
    if (r.error) throw std::runtime_error("could not convert native reply");
    args.GetReturnValue().Set(r.value);
  });
}
RfHandle UniformHandle(const Call& args) {
  const auto owner = Uint(args[0]), slot = Uint(args[1]),
             generation = Uint(args[2]);
  return {owner || slot || generation ? 4u : 0u, owner, slot, generation};
}
template <const char* Op, size_t Capacity = 4>
void InvokeNormalized(const Call& args) {
  Guard(args, [&](Isolate* i) {
    auto& context = Receiver(args);
    std::array<Argument, Capacity> owning;
    std::array<RfValue, Capacity> values{};
    const auto length = static_cast<size_t>(args.Length());
    if (length > values.size())
      throw std::invalid_argument("too many normalized arguments");
    for (size_t j = 0; j < length; ++j)
      owning[j].Convert(i, args[j], values[j]);
    Result reply{i, Null(i)};
    Check(rf_native_invoke(Live(context),
                          {reinterpret_cast<const uint8_t*>(Op),
                           std::char_traits<char>::length(Op)},
                          values.data(), length, Result::Receive, &reply),
          context, Op);
    if (reply.error) throw std::runtime_error("could not convert native reply");
    args.GetReturnValue().Set(reply.value);
  });
}

#define RF_NORMALIZED_OPERATIONS(X) \
  X(activeTexture)                  \
  X(bindBuffer)                     \
  X(bindTexture)                    \
  X(texParameteri)                  \
  X(generateMipmap)                 \
  X(pixelStorei)                    \
  X(enable)                         \
  X(disable)                        \
  X(blendFunc)                      \
  X(blendFuncSeparate)              \
  X(blendEquation)                  \
  X(blendEquationSeparate)          \
  X(blendColor)                     \
  X(depthFunc)                      \
  X(depthMask)                      \
  X(depthRange)                     \
  X(cullFace)                       \
  X(frontFace)                      \
  X(colorMask)                      \
  X(viewport)                       \
  X(getParameter)                   \
  X(getActiveAttrib)                \
  X(getActiveUniform)               \
  X(clear)                          \
  X(clearColor)                     \
  X(scissor)                        \
  X(isEnabled)

#define RF_EXTENDED_OPERATIONS(X)           \
  X(createFramebuffer, 0)                   \
  X(bindFramebuffer, 2)                     \
  X(framebufferTexture2D, 5)                \
  X(framebufferRenderbuffer, 4)             \
  X(checkFramebufferStatus, 1)              \
  X(deleteFramebuffer, 1)                   \
  X(isFramebuffer, 1)                       \
  X(getFramebufferAttachmentParameter, 3)   \
  X(createRenderbuffer, 0)                  \
  X(bindRenderbuffer, 2)                    \
  X(renderbufferStorage, 4)                 \
  X(deleteRenderbuffer, 1)                  \
  X(isRenderbuffer, 1)                      \
  X(getRenderbufferParameter, 2)            \
  X(clearDepth, 1)                          \
  X(clearStencil, 1)                        \
  X(stencilFunc, 3)                         \
  X(stencilFuncSeparate, 4)                 \
  X(stencilMask, 1)                         \
  X(stencilMaskSeparate, 2)                 \
  X(stencilOp, 3)                           \
  X(stencilOpSeparate, 4)                   \
  X(copyTexImage2D, 8)                      \
  X(copyTexSubImage2D, 8)                   \
  X(createVertexArrayOES, 0)                \
  X(bindVertexArrayOES, 1)                  \
  X(deleteVertexArrayOES, 1)                \
  X(isVertexArrayOES, 1)                    \
  X(getProgramInfoLog, 1)                   \
  X(getShaderInfoLog, 1)                    \
  X(getShaderPrecisionFormat, 2)            \
  X(lineWidth, 1)                           \
  X(vertexAttrib1f, 2)                      \
  X(vertexAttrib2f, 3)                      \
  X(vertexAttrib3f, 4)                      \
  X(vertexAttrib4f, 5)                      \
  X(vertexAttrib1fv, 2)                     \
  X(vertexAttrib2fv, 2)                     \
  X(vertexAttrib3fv, 2)                     \
  X(vertexAttrib4fv, 2)                     \
  X(bindAttribLocation, 3)                  \
  X(createProgram, 0)                       \
  X(createShader, 1)                        \
  X(attachShader, 2)                        \
  X(detachShader, 2)                        \
  X(deleteShader, 1)                        \
  X(deleteProgram, 1)                       \
  X(isShader, 1)                            \
  X(isProgram, 1)                           \
  X(getShaderSource, 1)                     \
  X(getShaderParameter, 2)                  \
  X(getProgramParameter, 2)                 \
  X(getAttachedShaders, 1)                  \
  X(getAttribLocation, 2)                   \
  X(getUniformLocation, 2)                  \
  X(getUniform, 2)                          \
  X(validateProgram, 1)                     \
  X(useProgram, 1)                          \
  X(createTexture, 0)                       \
  X(deleteTexture, 1)                       \
  X(isTexture, 1)                           \
  X(getTexParameter, 2)                     \
  X(texParameterf, 3)                       \
  X(hint, 2)                                \
  X(sampleCoverage, 2)                      \
  X(polygonOffset, 2)                       \
  X(polygonOffsetClampEXT, 3)               \
  X(compressedTexImage2D, 7)                \
  X(compressedTexSubImage2D, 8)             \
  X(vertexAttribPointer, 6)                 \
  X(getVertexAttrib, 2)                     \
  X(getVertexAttribOffset, 2)               \
  X(enableVertexAttribArray, 1)             \
  X(disableVertexAttribArray, 1)            \
  X(uniform2f, 3)                           \
  X(uniform3f, 4)                           \
  X(uniform4f, 5)                           \
  X(uniform2i, 3)                           \
  X(uniform3i, 4)                           \
  X(uniform4i, 5)                           \
  X(uniform1fv, 2)                          \
  X(uniform2fv, 2)                          \
  X(uniform1iv, 2)                          \
  X(uniform2iv, 2)                          \
  X(uniform3iv, 2)                          \
  X(uniform4iv, 2)                          \
  X(uniformMatrix2fv, 3)                    \
  X(takeReleases, 0)                         \
  X(finish, 0)                              \
  X(flush, 0)

#define RF_OPERATION_NAME(name) constexpr char kOp_##name[] = #name;
RF_NORMALIZED_OPERATIONS(RF_OPERATION_NAME)
#define RF_EXTENDED_NAME(name, capacity) RF_OPERATION_NAME(name)
RF_EXTENDED_OPERATIONS(RF_EXTENDED_NAME)
#undef RF_EXTENDED_NAME
#undef RF_OPERATION_NAME

void Uniform1f(const Call& args) {
  GuardFixed(args, [&] {
    auto& c = Receiver(args);
    RF_COUNT_SLOW(c, kOneF);
    const auto location = UniformHandle(args);
    const auto value = Num(args[3]);
    Check(rf_native_uniform1f(Live(c), location, value), c, "uniform1f");
  });
}
void Uniform1i(const Call& args) {
  GuardFixed(args, [&] {
    auto& context = Receiver(args);
    RF_COUNT_SLOW(context, kOneI);
    Check(rf_native_uniform1i(Live(context), UniformHandle(args), Int(args[3])),
          context, "uniform1i");
  });
}
template <unsigned Matrix>
void UniformSpan(const Call& args) {
  GuardFixed(args, [&] {
    auto& context = Receiver(args);
    if constexpr (Matrix != 1) {
      RF_COUNT_SLOW(context, Matrix == 3 ? kMat3 : Matrix == 4 ? kMat4 : kFour);
    }
    const auto location = UniformHandle(args);
    const auto input = args[Matrix >= 3 ? 4 : 3];
    if (!input->IsFloat32Array())
      throw std::invalid_argument("expected normalized floats");
    const auto data = ReadView(input);
    const auto* floats = reinterpret_cast<const float*>(data.data);
    const auto len = data.bytes / sizeof(float);
    if constexpr (Matrix == 1) {
      constexpr char op[] = "uniform3fv";
      RfValue operands[2]{};
      if (location.kind) {
        operands[0].tag = RF_HANDLE;
        operands[0].handle = location;
      }
      operands[1].tag = RF_F32;
      operands[1].data = floats;
      operands[1].len = len;
      Check(rf_native_invoke(Live(context), Bytes(op), operands, 2, nullptr,
                             nullptr),
            context, op);
    } else if constexpr (Matrix == 3) {
      Check(rf_native_uniform_matrix3fv(Live(context), location, Bool(args[3]),
                                        floats, len),
            context, "uniformMatrix3fv");
    } else if constexpr (Matrix == 4) {
      Check(rf_native_uniform_matrix4fv(Live(context), location, Bool(args[3]),
                                        floats, len),
            context, "uniformMatrix4fv");
    } else {
      Check(rf_native_uniform4fv(Live(context), location, floats, len), context,
            "uniform4fv");
    }
  });
}
void BufferSubData(const Call& args) {
  GuardFixed(args, [&] {
    auto& context = Receiver(args);
    const auto input = ReadView(args[2]);
    Check(rf_native_buffer_sub_data(Live(context), Uint(args[0]), Num(args[1]),
                                    {input.data, input.bytes}),
          context, "bufferSubData");
  });
}
template <bool SubImage>
void TexturePixels(const Call& args) {
  GuardFixed(args, [&] {
    auto& context = Receiver(args);
    RfValue pixels{};
    ViewData source;
    if (!args[8]->IsNullOrUndefined()) {
      source = ReadView(args[8]);
      pixels.tag = RF_PIXELS;
      pixels.aux = Uint(args[9]);
      pixels.data = source.data;
      pixels.len = source.bytes;
    }
    const auto target = Uint(args[0]);
    const auto level = Int(args[1]);
    const auto format = Uint(args[6]), type = Uint(args[7]);
    const auto status = SubImage
        ? rf_native_tex_sub_image_2d(Live(context), target, level, Int(args[2]),
                                     Int(args[3]), Int(args[4]), Int(args[5]),
                                     format, type, pixels)
        : rf_native_tex_image_2d(Live(context), target, level, Int(args[2]),
                                 Int(args[3]), Int(args[4]), Int(args[5]),
                                 format, type, pixels);
    Check(status, context, SubImage ? "texSubImage2D" : "texImage2D");
  });
}
void Uniform3fv(const Call& args) {
  GuardFixed(args, [&] {
    auto& c = Receiver(args);
    RF_COUNT_SLOW(c, kThree);
    const auto location = UniformHandle(args);
    const auto data = ReadView(args[3]);
    if (!args[3]->IsFloat32Array() || data.bytes != 12)
      throw std::invalid_argument(
          "uniform3fv native leaf requires three floats");
    Check(rf_native_uniform3fv(Live(c), location,
                               reinterpret_cast<const float*>(data.data)),
          c, "uniform3fv");
  });
}
void DrawArrays(const Call& args) {
  GuardFixed(args, [&] {
    auto& c = Receiver(args);
    RF_COUNT_SLOW(c, kArrays);
    Check(rf_native_draw_arrays(Live(c), Uint(args[0]), Int(args[1]),
                                Int(args[2])),
          c, "drawArrays");
  });
}
void DrawElements(const Call& args) {
  GuardFixed(args, [&] {
    auto& c = Receiver(args);
    RF_COUNT_SLOW(c, kElements);
    Check(rf_native_draw_elements(Live(c), Uint(args[0]), Int(args[1]),
                                  Uint(args[2]), Num(args[3])),
          c, "drawElements");
  });
}
#ifdef REFRAL_V8_FAST_API
RfHandle FastLocation(Local<Value> a, Local<Value> b, Local<Value> c) {
  const auto owner = Uint(a), slot = Uint(b), generation = Uint(c);
  return {owner || slot || generation ? 4u : 0u, owner, slot, generation};
}
void FastUniform1f(Local<Object> receiver, Local<Value> owner,
                   Local<Value> slot, Local<Value> generation, double value,
                   FastApiCallbackOptions& options) {
  FastFixed<kOneF>(receiver, options, [&](RfContext* c) {
    return rf_native_uniform1f(c, FastLocation(owner, slot, generation), value);
  });
}
void FastUniform1i(Local<Object> receiver, Local<Value> owner,
                   Local<Value> slot, Local<Value> generation,
                   Local<Value> value, FastApiCallbackOptions& options) {
  FastFixed<kOneI>(receiver, options, [&](RfContext* c) {
    return rf_native_uniform1i(c, FastLocation(owner, slot, generation),
                               Int(value));
  });
}
template <HotSite Site>
uint32_t FastSpan(RfContext* c, RfHandle location, bool transpose,
                  Local<Value> value) {
  if (!value->IsFloat32Array())
    throw std::invalid_argument("expected normalized floats");
  // v24.14.0 has no FastApiTypedArray. The normalized V8 value gives us
  // the same fixed attached backing-store checks as the slow leaf.
  const auto view = ReadView(value);
  const auto* data = reinterpret_cast<const float*>(view.data);
  const auto len = view.bytes / sizeof(float);
  if constexpr (Site == kThree) {
    if (len != 3)
      throw std::invalid_argument(
          "uniform3fv native leaf requires three floats");
    return rf_native_uniform3fv(c, location, data);
  } else if constexpr (Site == kFour) {
    return rf_native_uniform4fv(c, location, data, len);
  } else if constexpr (Site == kMat3) {
    return rf_native_uniform_matrix3fv(c, location, transpose, data, len);
  } else {
    return rf_native_uniform_matrix4fv(c, location, transpose, data, len);
  }
}
template <HotSite Site>
void FastVector(Local<Object> receiver, Local<Value> owner, Local<Value> slot,
                Local<Value> generation, Local<Value> data,
                FastApiCallbackOptions& options) {
  FastFixed<Site>(receiver, options, [&](RfContext* c) {
    return FastSpan<Site>(c, FastLocation(owner, slot, generation), false,
                          data);
  });
}
template <HotSite Site>
void FastMatrix(Local<Object> receiver, Local<Value> owner, Local<Value> slot,
                Local<Value> generation, Local<Value> transpose,
                Local<Value> data, FastApiCallbackOptions& options) {
  FastFixed<Site>(receiver, options, [&](RfContext* c) {
    return FastSpan<Site>(c, FastLocation(owner, slot, generation),
                          Bool(transpose), data);
  });
}
void FastDrawArrays(Local<Object> receiver, Local<Value> mode,
                    Local<Value> first, Local<Value> count,
                    FastApiCallbackOptions& options) {
  FastFixed<kArrays>(receiver, options, [&](RfContext* c) {
    return rf_native_draw_arrays(c, Uint(mode), Int(first), Int(count));
  });
}
void FastDrawElements(Local<Object> receiver, Local<Value> mode,
                      Local<Value> count, Local<Value> type, double offset,
                      FastApiCallbackOptions& options) {
  FastFixed<kElements>(receiver, options, [&](RfContext* c) {
    return rf_native_draw_elements(c, Uint(mode), Int(count), Uint(type),
                                   offset);
  });
}
#endif
#undef RF_COUNT_SLOW
void Resize(const Call& args) {
  Guard(args, [&](Isolate*) {
    auto& c = Receiver(args);
    Check(rf_native_resize(Live(c), Uint(args[0]), Uint(args[1])), c, "resize");
  });
}
void Read(const Call& args) {
  Guard(args, [&](Isolate* i) {
    auto& c = Receiver(args);
    const size_t w = Uint(args[2]), h = Uint(args[3]);
    if (w > c.device->limits().maxTextureDimension2D ||
        h > c.device->limits().maxTextureDimension2D)
      throw std::invalid_argument("invalid native readback size");
    const size_t len = w * h * 4;
    auto ab = ArrayBuffer::New(i, len);
    auto backing = ab->GetBackingStore();
    auto read = args[4]->IsTrue() ? rf_native_read_default : rf_native_read;
    Check(read(Live(c), Uint(args[0]), Uint(args[1]), w, h,
               static_cast<uint8_t*>(backing->Data()), len),
          c, "readPixels");
    args.GetReturnValue().Set(Uint8Array::New(ab, 0, len));
  });
}
struct Variables {
  std::vector<RfVariable> rows;
  std::vector<std::string> names;
  void Load(Isolate* i, Local<Value> input, bool attributes, bool samplers = false) {
    if (!input->IsArray())
      throw std::invalid_argument("expected reflected layout array");
    auto a = input.As<Array>();
    const auto length = a->Length();
    if (length > 4096)
      throw std::invalid_argument("reflected layout too large");
    names.reserve(length);
    rows.reserve(length);
    for (uint32_t j = 0; j < length; ++j) {
      Local<Value> row;
      if (!a->Get(i->GetCurrentContext(), j).ToLocal(&row))
        throw std::invalid_argument("invalid layout entry");
      names.push_back(Utf8(i, Get(i, row, "name")));
      RfVariable v{};
      v.name = Bytes(names.back());
      v.type = Uint(Get(i, row, "type"));
      v.size = Uint(Get(i, row, "size"));
      if (attributes) {
        v.location = Uint(Get(i, row, "location"));
      } else if (!samplers) {
        auto offset = [&](const char* k) -> uint64_t {
          auto o = Get(i, row, k);
          return o->IsNullOrUndefined() ? UINT64_MAX : Uint(o);
        };
        v.vertex_offset = offset("vertexOffset");
        v.fragment_offset = offset("fragmentOffset");
        v.array_stride = Uint(Get(i, row, "arrayStride"));
        v.matrix_stride = Uint(Get(i, row, "matrixStride"));
      }
      rows.push_back(v);
    }
  }
};
void Commit(const Call& args) {
  Guard(args, [&](Isolate* i) {
    auto& c = Receiver(args);
    const bool link = Bool(args[0]);
    const auto h = ReadHandle(i, args[1]);
    const auto req = Uint(args[2]);
    const auto id = Uint(args[3]);
    const bool success = Bool(args[4]);
    const auto log = Utf8(i, args[5]);
    Variables attributes, uniforms, samplers;
    RfLayout layout{};
    Executable exec;
    if (link && success) {
      const auto p = args[6];
      attributes.Load(i, Get(i, p, "attributes"), true);
      uniforms.Load(i, Get(i, p, "uniforms"), false);
      const auto sampled = Get(i, p, "samplers");
      samplers.Load(i, sampled, false, true);
      for (uint32_t j = 0; j < samplers.rows.size(); ++j) {
        Local<Value> row;
        if (!sampled.As<Array>()->Get(i->GetCurrentContext(), j).ToLocal(&row))
          throw std::invalid_argument("invalid sampler layout entry");
        const auto sampler = Uint(Get(i, row, "samplerBinding"));
        const auto texture = Uint(Get(i, row, "textureBinding"));
        for (uint32_t element = 0; element < samplers.rows[j].size; ++element)
          exec.sampled.push_back({samplers.rows[j].type, sampler + 2 * element,
                                  texture + 2 * element});
      }
      exec.vertex = Utf8(i, Get(i, p, "vertexWGSL"));
      exec.fragment = Utf8(i, Get(i, p, "fragmentWGSL"));
      exec.vertex_entry = Utf8(i, Get(i, p, "vertexEntryPoint"));
      exec.fragment_entry = Utf8(i, Get(i, p, "fragmentEntryPoint"));
      exec.v_bytes = Uint(Get(i, p, "vertexUniformBufferSize"));
      exec.f_bytes = Uint(Get(i, p, "fragmentUniformBufferSize"));
      exec.driver_bytes = Uint(Get(i, p, "driverUniformBufferSize"));
      const auto uses_gradients = Get(i, p, "fragmentUsesImplicitGradients");
      if (uses_gradients->IsBoolean())
        exec.fragment_uses_implicit_gradients = uses_gradients->IsTrue();
      layout = {attributes.rows.data(), uniforms.rows.data(),
                attributes.rows.size(), uniforms.rows.size(),
                exec.v_bytes,           exec.f_bytes,
                samplers.rows.data(),   samplers.rows.size()};
      if (!args[7]->IsNullOrUndefined()) {
        exec.run = Utf8(i, Get(i, args[7], "wgsl"));
        exec.run_entry = Utf8(i, Get(i, args[7], "entryPoint"));
        exec.run_stride = Uint(Get(i, args[7], "stride"));
      }
      if (!args[8]->IsNullOrUndefined()) {
        const auto vertex = Get(i, args[8], "vertex");
        const auto fragment = Get(i, args[8], "fragment");
        exec.both_vertex = Utf8(i, Get(i, vertex, "wgsl"));
        exec.both_vertex_entry = Utf8(i, Get(i, vertex, "entryPoint"));
        exec.both_stride = Uint(Get(i, vertex, "stride"));
        exec.run_fragment = Utf8(i, Get(i, fragment, "wgsl"));
        exec.run_fragment_entry = Utf8(i, Get(i, fragment, "entryPoint"));
        exec.run_f_stride = Uint(Get(i, fragment, "stride"));
        exec.run_locations = Uint(Get(i, args[8], "locationLimit"));
        exec.run_variables = Uint(Get(i, args[8], "variables"));
      }
    }
    Result reply{i, Null(i)};
    Check(rf_native_commit(Live(c), link, h, req, id, success, Bytes(log),
                           &layout, Result::Receive, &reply),
          c, link ? "linkProgram" : "compileShader");
    if (reply.error)
      throw std::runtime_error("could not convert native commit result");
    if (link && success && reply.value->IsTrue())
      c.host->Install(id, std::move(exec));
    args.GetReturnValue().Set(reply.value);
  });
}
void Release(const Call& args) {
  Guard(args, [&](Isolate*) {
    auto& c = Receiver(args);
    Live(c);
    if (c.host) c.host->Release(Uint(args[0]));
  });
}
void StatsForTesting(const Call& args) {
  Guard(args, [&](Isolate* i) {
    auto& c = Receiver(args);
    Live(c);
    const Stats empty{};
    const auto& stats = c.host ? c.host->stats() : empty;
    auto obj = Object::New(i);
#define RF_STAT(name) Set(i, obj, #name, Number::New(i, stats.name));
    RF_COUNTERS(RF_STAT)
#undef RF_STAT
#ifdef REFRAL_V8_FAST_API
    for (size_t site = 0; site < kHotNames.size(); ++site) {
      for (bool fast : {false, true}) {
        auto name = std::string(fast ? "fast_" : "slow_") + kHotNames[site];
        Set(i, obj, name.c_str(), Number::New(i, c.binding_calls[site][fast]));
      }
    }
#endif
    const auto memory = c.device->Memory();
    Set(i, obj, "live_dawn_buffers", Number::New(i, memory.buffers));
    Set(i, obj, "live_dawn_buffer_bytes", Number::New(i, memory.buffer_bytes));
    Set(i, obj, "live_dawn_textures", Number::New(i, memory.textures));
    Set(i, obj, "live_dawn_texture_bytes",
        Number::New(i, memory.texture_bytes));
    args.GetReturnValue().Set(obj);
  });
}
void Diagnostics(const Call& args) {
  Guard(args, [&](Isolate* i) {
    auto& c = Receiver(args);
    Live(c);
    auto errors = c.device->Errors();
    if (c.host && !c.host->error().empty()) errors.push_back(c.host->error());
    auto values = Array::New(i, errors.size());
    for (uint32_t j = 0; j < errors.size(); ++j)
      if (!values
               ->CreateDataProperty(
                   i->GetCurrentContext(), j,
                   Strings(i, errors[j].data(), errors[j].size()))
               .FromMaybe(false))
        throw std::runtime_error("could not write Dawn diagnostics");
    args.GetReturnValue().Set(values);
  });
}
void Dispose(const Call& args) {
  Guard(args, [&](Isolate*) {
    auto& c = Receiver(args);
    c.rust.reset();
    c.host.reset();
    c.batch.Reset();
    c.disposed = true;
  });
}
void ReleaseLostHost(const Call& args) {
  Guard(args, [&](Isolate*) {
    auto& c = Receiver(args);
    // The Rust generation remains queryable. Its lost-state paths no longer
    // call the executor. This private operation also marks it if necessary.
    Check(rf_native_invoke(Live(c), Bytes("markLost"), nullptr, 0, nullptr,
                           nullptr),
          c, "markLost");
    c.host.reset();
  });
}
void ForceDeviceLossForTesting(const Call& args) {
  Guard(args, [&](Isolate*) {
    auto& env = *static_cast<Environment*>(args.Data().As<External>()->Value());
    if (!env.device) throw std::invalid_argument("prepare the Dawn device first");
    env.device->procs().deviceForceLoss(env.device->device(),
                                      WGPUDeviceLostReason_Unknown,
                                      Text("Refral loss probe"));
  });
}
void DeviceLoss(const Call& args) {
  Guard(args, [&](Isolate* i) {
    auto& env = *static_cast<Environment*>(args.Data().As<External>()->Value());
    auto it = env.devices.find(Uint(args[0]));
    if (it == env.devices.end()) return;
    auto device = it->second.lock();
    if (!device) return;
    device->Poll();
    if (!device->Lost()) return;
    auto errors = device->Errors();
    const auto message = errors.empty() ? std::string("Dawn device lost")
                                        : std::move(errors.back());
    args.GetReturnValue().Set(Strings(i, message.data(), message.size()));
  });
}
void Prepare(const Call& args) {
  Guard(args, [&](Isolate* i) {
    auto& env = *static_cast<Environment*>(args.Data().As<External>()->Value());
    if (!env.device || env.device->Lost()) {
      CheckAbi();
      env.device = std::make_shared<Device>();
      std::erase_if(env.devices, [](const auto& entry) { return entry.second.expired(); });
      env.devices[++env.device_generation] = env.device;
    }
    auto o = Object::New(i);
    Set(i, o, "adapter",
        Strings(i, env.device->name().data(), env.device->name().size()));
    Set(i, o, "maxBufferSize",
        Number::New(i, env.device->limits().maxBufferSize));
    Set(i, o, "maxTextureDimension2D",
        Integer::NewFromUnsigned(i,
                                 env.device->limits().maxTextureDimension2D));
    Set(i, o, "deviceGeneration", Integer::NewFromUnsigned(i, env.device_generation));
    Set(i, o, "abi", Integer::NewFromUnsigned(i, rf_native_abi_version()));
    Set(i, o, "float32Filterable",
        Boolean::New(i, env.device->float32_filterable()));
    Set(i, o, "depthClipControl",
        Boolean::New(i, env.device->depth_clip_control()));
    args.GetReturnValue().Set(o);
  });
}
void Create(const Call& args) {
  Guard(args, [&](Isolate* i) {
    auto& env = *static_cast<Environment*>(args.Data().As<External>()->Value());
    if (!env.device)
      throw std::invalid_argument("prepare the Dawn device first");
    auto o = args[0];
    RfContextOptions config{
        .context_id = Uint(Get(i, o, "contextId")),
        .width = Uint(Get(i, o, "width")),
        .height = Uint(Get(i, o, "height")),
        .alpha = Bool(Get(i, o, "alpha")),
        .depth = Bool(Get(i, o, "depth")),
        .attribute_limit = Uint(Get(i, o, "attributeLimit")),
        .texture_dimension = env.device->limits().maxTextureDimension2D,
        .float32_filterable = env.device->float32_filterable(),
        .buffer_limit = uint64_t(Num(Get(i, o, "maxBufferSize"))),
        .stencil = Get(i, o, "stencil")->IsTrue(),
        .depth_clip_control = env.device->depth_clip_control()};
    if (config.width > env.device->limits().maxTextureDimension2D ||
        config.height > env.device->limits().maxTextureDimension2D ||
        config.buffer_limit > env.device->limits().maxBufferSize)
      throw std::invalid_argument("native context exceeds Dawn limits");
    auto p = Utf8(i, Get(i, o, "policy"));
    const auto policy = p == "auto-two-stage" ? RunPolicy::kAutoTwoStage
                        : p == "ordinary"     ? RunPolicy::kOrdinary
                        : p == "two-stage"    ? RunPolicy::kTwoStage
                        : p == "pending"      ? RunPolicy::kPending
                        : p == "rejected"     ? RunPolicy::kRejected
                        : p == "ready"        ? RunPolicy::kReady
                                              : RunPolicy::kAuto;
    Host::Config host_config{
        .policy = policy,
        .audit = Bool(Get(i, o, "audit")),
        .allow_implicit_gradient_draw_runs =
            Get(i, o, "allowImplicitGradientDrawRuns")->IsTrue(),
        .separate_implicit_gradient_draw_runs =
            Get(i, o, "separateImplicitGradientDrawRuns")->IsTrue()};
    auto c = std::make_unique<Context>(env, config, host_config);
    Local<Object> object;
    if (!env.type.Get(i)
             ->InstanceTemplate()
             ->NewInstance(i->GetCurrentContext())
             .ToLocal(&object))
      return;
    env.contexts.insert(c.get());
    object->SetInternalField(0, External::New(i, c.get()));
    c->handle.Reset(i, object);
    c->handle.SetWeak(c.get(), Context::Collect, WeakCallbackType::kParameter);
    c.release();
    args.GetReturnValue().Set(object);
  });
}
void DecodeJpegForNode(const Call& args) {
  Guard(args, [&](Isolate* i) {
    const auto input = ReadView(args[0]);
    const auto image = DecodeJpeg({input.data, input.bytes});
    const auto output = Object::New(i);
    Set(i, output, "width", Integer::NewFromUnsigned(i, image.width));
    Set(i, output, "height", Integer::NewFromUnsigned(i, image.height));
    Set(i, output, "bytes", Binary(i, image.rgba.data(), image.rgba.size(), RF_BYTES));
    if (!image.srgb.empty())
      Set(i, output, "srgb", Binary(i, image.srgb.data(), image.srgb.size(), RF_BYTES));
    args.GetReturnValue().Set(output);
  });
}
void ConvertImageProfileForNode(const Call& args) {
  Guard(args, [&](Isolate* i) {
    const auto rgba = ReadView(args[0]);
    const auto profile = ReadView(args[1]);
    if (rgba.bytes % 4) throw std::invalid_argument("expected RGBA8 bytes");
    const auto converted = ConvertImageProfile({rgba.data, rgba.bytes},
                                                {profile.data, profile.bytes});
    args.GetReturnValue().Set(converted.empty() ? Local<Value>(Null(i))
        : Binary(i, converted.data(), converted.size(), RF_BYTES));
  });
}
}  // namespace

NODE_MODULE_INIT() {
  auto* isolate = context->GetIsolate();
  auto* env = new Environment(isolate);
  node::AddEnvironmentCleanupHook(isolate, Environment::Cleanup, env);
  auto data = External::New(isolate, env);
  auto type = FunctionTemplate::New(isolate);
  type->SetClassName(Key(isolate, "RefralNativeDrawingCore"));
  auto prototype = type->InstanceTemplate();
  prototype->SetInternalFieldCount(1);
  auto signature = Signature::New(isolate, type);
  auto method = [&](const char* name, FunctionCallback callback) {
    prototype->Set(Key(isolate, name),
                   FunctionTemplate::New(isolate, callback, Local<Value>(),
                                         signature, 0,
                                         ConstructorBehavior::kThrow));
  };
  // Leave the original hot callbacks on the compact instance template. The
  // larger texture and state surface can share slots on the prototype.
  auto extended_method = [&](const char* name, FunctionCallback callback) {
    type->PrototypeTemplate()->Set(
        Key(isolate, name),
        FunctionTemplate::New(isolate, callback, Local<Value>(), signature,
                              0, ConstructorBehavior::kThrow));
  };
  method("invoke", Invoke);
  method("commit", Commit);
  method("releaseArtifact", Release);
  method("drainBatch", DrainBatch);
  extended_method("setBatchBuffer", SetBatchBuffer);
#ifdef REFRAL_V8_FAST_API
  const auto hot_method = [&](const char* name, FunctionCallback callback,
                              int length, const CFunction* fast, bool own) {
    Local<Template> target = own ? Local<Template>(prototype)
                                 : Local<Template>(type->PrototypeTemplate());
    target->Set(Key(isolate, name),
                FunctionTemplate::New(isolate, callback, Local<Value>(),
                                      signature, length, ConstructorBehavior::kThrow,
                                      SideEffectType::kHasSideEffect, fast));
  };
#define RF_HOT(name, slow, fast, length, own)                \
  static const CFunction api_##name = CFunction::Make(fast); \
  hot_method(#name, slow, length, &api_##name, own)
  RF_HOT(uniform1f, Uniform1f, FastUniform1f, 4, true);
  RF_HOT(uniform1i, Uniform1i, FastUniform1i, 4, false);
  RF_HOT(uniform3fv, Uniform3fv, FastVector<kThree>, 4, true);
  RF_HOT(uniform4fv, UniformSpan<0>, FastVector<kFour>, 4, false);
  RF_HOT(uniformMatrix3fv, UniformSpan<3>, FastMatrix<kMat3>, 5, false);
  RF_HOT(uniformMatrix4fv, UniformSpan<4>, FastMatrix<kMat4>, 5, false);
  RF_HOT(drawArrays, DrawArrays, FastDrawArrays, 3, true);
  RF_HOT(drawElements, DrawElements, FastDrawElements, 4, true);
#undef RF_HOT
#else
  method("uniform1f", Uniform1f);
  extended_method("uniform1i", Uniform1i);
  method("uniform3fv", Uniform3fv);
  extended_method("uniform4fv", UniformSpan<0>);
  extended_method("uniformMatrix3fv", UniformSpan<3>);
  extended_method("uniformMatrix4fv", UniformSpan<4>);
  method("drawArrays", DrawArrays);
  method("drawElements", DrawElements);
#endif
  extended_method("uniform3fvList", UniformSpan<1>);
  extended_method("bufferSubData", BufferSubData);
  extended_method("texImage2D", TexturePixels<false>);
  extended_method("texSubImage2D", TexturePixels<true>);
#define RF_REGISTER_OP(name) extended_method(#name, InvokeNormalized<kOp_##name>);
  RF_NORMALIZED_OPERATIONS(RF_REGISTER_OP)
#undef RF_REGISTER_OP
#undef RF_NORMALIZED_OPERATIONS
#define RF_REGISTER_EXTENDED(name, capacity) \
  extended_method(#name, InvokeNormalized<kOp_##name, capacity>);
  RF_EXTENDED_OPERATIONS(RF_REGISTER_EXTENDED)
#undef RF_REGISTER_EXTENDED
#undef RF_EXTENDED_OPERATIONS
  method("resize", Resize);
  method("read", Read);
  method("stats", StatsForTesting);
  method("diagnostics", Diagnostics);
  method("dispose", Dispose);
  extended_method("releaseLostHost", ReleaseLostHost);
  env->type.Reset(isolate, type);
  Set(isolate, exports, "prepare",
      Function::New(context, Prepare, data).ToLocalChecked());
  Set(isolate, exports, "create",
      Function::New(context, Create, data).ToLocalChecked());
  Set(isolate, exports, "forceDeviceLossForTesting",
      Function::New(context, ForceDeviceLossForTesting, data).ToLocalChecked());
  Set(isolate, exports, "deviceLoss",
      Function::New(context, DeviceLoss, data).ToLocalChecked());
  Set(isolate, exports, "decodeJpeg",
      Function::New(context, DecodeJpegForNode).ToLocalChecked());
  Set(isolate, exports, "convertImageProfile",
      Function::New(context, ConvertImageProfileForNode).ToLocalChecked());
}
}  // namespace refral
