// Optional dynamic control. No Rust, Refral compiler, or fixture-specific
// programs/locations are used by this addon.
#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <EGL/eglext_angle.h>
#include <GLES2/gl2.h>
#include <node.h>
#include <v8.h>

#include <memory>
#include <stdexcept>
#include <string>
#include <unordered_set>

#include "device.h"

extern "C" void (*rfAngleProc(const char*))();
namespace {
using namespace v8;
using Call = FunctionCallbackInfo<Value>;

template <class T>
T Load(const char* name) {
  auto f = rfAngleProc(name);
  if (!f)
    throw std::runtime_error(std::string("Missing ANGLE procedure ") + name);
  return reinterpret_cast<T>(f);
}
#define PROC(name) decltype(&::name) name = Load<decltype(&::name)>(#name)
struct Procs {
  PROC(eglGetPlatformDisplay);
  PROC(eglInitialize);
  PROC(eglChooseConfig);
  PROC(eglGetError);
  PROC(eglCreateContext);
  PROC(eglMakeCurrent);
  PROC(eglDestroyContext);
  PROC(eglTerminate);
  PROC(glGetString);
  PROC(glGetError);
  PROC(glGetIntegerv);
  PROC(glGenTextures);
  PROC(glBindTexture);
  PROC(glTexImage2D);
  PROC(glGenFramebuffers);
  PROC(glBindFramebuffer);
  PROC(glFramebufferTexture2D);
  PROC(glCheckFramebufferStatus);
  PROC(glGenRenderbuffers);
  PROC(glBindRenderbuffer);
  PROC(glRenderbufferStorage);
  PROC(glFramebufferRenderbuffer);
  PROC(glCreateShader);
  PROC(glShaderSource);
  PROC(glCompileShader);
  PROC(glGetShaderiv);
  PROC(glGetShaderInfoLog);
  PROC(glDeleteShader);
  PROC(glCreateProgram);
  PROC(glAttachShader);
  PROC(glLinkProgram);
  PROC(glGetProgramiv);
  PROC(glGetProgramInfoLog);
  PROC(glUseProgram);
  PROC(glGetAttribLocation);
  PROC(glBindAttribLocation);
  PROC(glGetUniformLocation);
  PROC(glDeleteProgram);
  PROC(glGenBuffers);
  PROC(glDeleteBuffers);
  PROC(glBindBuffer);
  PROC(glBufferData);
  PROC(glBufferSubData);
  PROC(glEnableVertexAttribArray);
  PROC(glDisableVertexAttribArray);
  PROC(glVertexAttribPointer);
  PROC(glUniform1f);
  PROC(glUniform3fv);
  PROC(glDrawArrays);
  PROC(glDrawElements);
  PROC(glClearColor);
  PROC(glClear);
  PROC(glViewport);
  PROC(glFlush);
  PROC(glFinish);
  PROC(glReadPixels);
};
#undef PROC

struct Angle;
struct Environment {
  explicit Environment(Isolate* i) : isolate(i) {}
  Isolate* isolate;
  Global<FunctionTemplate> type;
  std::unique_ptr<Procs> gl;
  Angle* current = nullptr;
  std::unordered_set<Angle*> contexts;
  static void Cleanup(void* p);
};
struct Angle {
  Environment& env;
  const Procs& gl;
  refral::Device device;
  EGLDisplay display = EGL_NO_DISPLAY;
  EGLContext context = EGL_NO_CONTEXT;
  bool initialized = false;
  bool audit;
  GLuint target = 0, color = 0, depth = 0;
  uint32_t width, height;
  uint64_t draws = 0;
  std::string renderer;
  Global<Object> js;

  Angle(Environment& e, uint32_t w, uint32_t h, bool audit)
      : env(e), gl(*e.gl), audit(audit), width(w), height(h) {}
  void Init() {
    const auto& table = refral::NativeProcs();
    const EGLAttrib attrs[] = {EGL_PLATFORM_ANGLE_TYPE_ANGLE,
                               EGL_PLATFORM_ANGLE_TYPE_WEBGPU_ANGLE,
                               EGL_PLATFORM_ANGLE_DAWN_PROC_TABLE_ANGLE,
                               reinterpret_cast<EGLAttrib>(&table),
                               EGL_PLATFORM_ANGLE_WEBGPU_INSTANCE_ANGLE,
                               reinterpret_cast<EGLAttrib>(device.instance()),
                               EGL_PLATFORM_ANGLE_WEBGPU_DEVICE_ANGLE,
                               reinterpret_cast<EGLAttrib>(device.device()),
                               EGL_NONE};
    display =
        gl.eglGetPlatformDisplay(EGL_PLATFORM_ANGLE_ANGLE, nullptr, attrs);
    EGLConfig config;
    EGLint n = 0;
    const EGLint format[] = {EGL_SURFACE_TYPE,
                             EGL_PBUFFER_BIT,
                             EGL_RENDERABLE_TYPE,
                             EGL_OPENGL_ES2_BIT,
                             EGL_RED_SIZE,
                             8,
                             EGL_GREEN_SIZE,
                             8,
                             EGL_BLUE_SIZE,
                             8,
                             EGL_ALPHA_SIZE,
                             8,
                             EGL_SAMPLES,
                             0,
                             EGL_NONE};
    initialized = gl.eglInitialize(display, nullptr, nullptr);
    if (!initialized || !gl.eglChooseConfig(display, format, &config, 1, &n) ||
        n == 0)
      throw std::runtime_error("ANGLE/Dawn EGL configuration failed");
    const EGLint version[] = {EGL_CONTEXT_CLIENT_VERSION, 2,
                              EGL_CONTEXT_WEBGL_COMPATIBILITY_ANGLE, EGL_TRUE,
                              EGL_NONE};
    context = gl.eglCreateContext(display, config, EGL_NO_CONTEXT, version);
    if (context == EGL_NO_CONTEXT)
      throw std::runtime_error("ANGLE/Dawn context creation failed");
    Use();
    const auto* name =
        reinterpret_cast<const char*>(gl.glGetString(GL_RENDERER));
    if (!name || std::string(name).find("WebGPU") == std::string::npos)
      throw std::runtime_error("ANGLE did not select Dawn");
    renderer = device.name() + " / " + name;

    gl.glGenTextures(1, &color);
    gl.glBindTexture(GL_TEXTURE_2D, color);
    gl.glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, width, height, 0, GL_RGBA,
                    GL_UNSIGNED_BYTE, nullptr);
    gl.glGenFramebuffers(1, &target);
    gl.glBindFramebuffer(GL_FRAMEBUFFER, target);
    gl.glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0,
                              GL_TEXTURE_2D, color, 0);
    gl.glGenRenderbuffers(1, &depth);
    gl.glBindRenderbuffer(GL_RENDERBUFFER, depth);
    gl.glRenderbufferStorage(GL_RENDERBUFFER, GL_DEPTH_COMPONENT16, width,
                             height);
    gl.glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_DEPTH_ATTACHMENT,
                                 GL_RENDERBUFFER, depth);
    if (gl.glCheckFramebufferStatus(GL_FRAMEBUFFER) != GL_FRAMEBUFFER_COMPLETE)
      throw std::runtime_error("ANGLE/Dawn default target incomplete");
    gl.glBindTexture(GL_TEXTURE_2D, 0);
    gl.glBindRenderbuffer(GL_RENDERBUFFER, 0);
    gl.glViewport(0, 0, width, height);
    gl.glClear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT);
    if (gl.glGetError() != GL_NO_ERROR)
      throw std::runtime_error("ANGLE/Dawn target initialization error");
  }
  void Use() {
    if (context == EGL_NO_CONTEXT)
      throw std::runtime_error("ANGLE control context is disposed");
    if (env.current == this) return;
    if (!gl.eglMakeCurrent(display, EGL_NO_SURFACE, EGL_NO_SURFACE, context))
      throw std::runtime_error("ANGLE surfaceless eglMakeCurrent failed");
    env.current = this;
  }
  void Dispose() {
    if (env.current == this) {
      gl.eglMakeCurrent(display, EGL_NO_SURFACE, EGL_NO_SURFACE,
                        EGL_NO_CONTEXT);
      env.current = nullptr;
    }
    if (context != EGL_NO_CONTEXT) gl.eglDestroyContext(display, context);
    if (initialized) gl.eglTerminate(display);
    context = EGL_NO_CONTEXT;
    initialized = false;
  }
  ~Angle() {
    Dispose();
    js.Reset();
    env.contexts.erase(this);
  }
  static void Collect(const WeakCallbackInfo<Angle>& info) {
    delete info.GetParameter();
  }
};
void Environment::Cleanup(void* p) {
  auto* e = static_cast<Environment*>(p);
  while (!e->contexts.empty()) delete *e->contexts.begin();
  e->type.Reset();
  delete e;
}

Local<String> Text(Isolate* i, const char* raw, int size = -1) {
  return String::NewFromUtf8(i, raw, NewStringType::kNormal, size)
      .ToLocalChecked();
}
std::string Code(Isolate* i, Local<Value> v) {
  if (!v->IsString()) throw std::invalid_argument("expected an ANGLE string");
  String::Utf8Value value(i, v);
  return *value ? std::string(*value, value.length()) : std::string();
}
template <class F>
void Guard(const Call& args, F action) noexcept {
  auto* i = args.GetIsolate();
  try {
    action(i);
  } catch (const std::exception& e) {
    i->ThrowException(Exception::Error(Text(i, e.what())));
  } catch (...) {
    i->ThrowException(Exception::Error(Text(i, "ANGLE control failure")));
  }
}
enum Op {
  kCreateShader,
  kShaderSource,
  kCompileShader,
  kShaderParameter,
  kShaderLog,
  kDeleteShader,
  kCreateProgram,
  kAttachShader,
  kLinkProgram,
  kProgramParameter,
  kProgramLog,
  kUseProgram,
  kAttribLocation,
  kBindAttribLocation,
  kUniformLocation,
  kDeleteProgram,
  kCreateBuffer,
  kDeleteBuffer,
  kBindBuffer,
  kBufferData,
  kBufferSubData,
  kEnableArray,
  kDisableArray,
  kAttribPointer,
  kUniform1f,
  kUniform3fv,
  kDrawArrays,
  kDrawElements,
  kClearColor,
  kClear,
  kViewport,
  kFlush,
  kFinish,
  kRead,
  kGetError,
  kGetParameter,
  kRenderer,
  kDiagnostics,
  kDrawCount,
  kMemory,
  kDispose
};
void Dispatch(const Call& args) {
  Guard(args, [&](Isolate* i) {
    auto* a =
        static_cast<Angle*>(args.This()->GetAlignedPointerFromInternalField(0));
    if (!a) throw std::invalid_argument("invalid ANGLE control receiver");
    const auto op = static_cast<Op>(args.Data().As<Integer>()->Value());
    if (op == kDispose) {
      a->Dispose();
      return;
    }
    a->Use();
    const auto& gl = a->gl;
    auto num = [&](int j) {
      if (!args[j]->IsNumber())
        throw std::invalid_argument("expected ANGLE numeric argument");
      return args[j].As<Number>()->Value();
    };
    auto name = [&](int j) -> GLuint {
      return args[j]->IsNullOrUndefined() ? 0 : GLuint(num(j));
    };
    auto ptr = [&](int j) {
      return reinterpret_cast<const void*>(GLintptr(num(j)));
    };
    auto string = [&](int j) { return Code(i, args[j]); };
    auto buffer = [&](int j) {
      if (!args[j]->IsArrayBufferView())
        throw std::invalid_argument("expected ANGLE buffer view");
      return args[j].As<ArrayBufferView>();
    };
    auto value = args.GetReturnValue();
    switch (op) {
      case kCreateShader:
        value.Set(gl.glCreateShader(num(0)));
        break;
      case kShaderSource: {
        auto code = string(1);
        const auto* source = code.data();
        GLint n = code.size();
        gl.glShaderSource(name(0), 1, &source, &n);
        break;
      }
      case kCompileShader:
        gl.glCompileShader(name(0));
        break;
      case kShaderParameter:
      case kProgramParameter: {
        const GLenum tag = num(1);
        GLint n = 0;
        if (op == kShaderParameter)
          gl.glGetShaderiv(name(0), tag, &n);
        else
          gl.glGetProgramiv(name(0), tag, &n);
        if (tag == GL_COMPILE_STATUS || tag == GL_LINK_STATUS ||
            tag == GL_DELETE_STATUS || tag == GL_VALIDATE_STATUS)
          value.Set(n != 0);
        else
          value.Set(n);
        break;
      }
      case kShaderLog:
      case kProgramLog: {
        GLint n = 0;
        if (op == kShaderLog)
          gl.glGetShaderiv(name(0), GL_INFO_LOG_LENGTH, &n);
        else
          gl.glGetProgramiv(name(0), GL_INFO_LOG_LENGTH, &n);
        std::string log(n > 0 ? n : 1, '\0');
        if (op == kShaderLog)
          gl.glGetShaderInfoLog(name(0), log.size(), &n, log.data());
        else
          gl.glGetProgramInfoLog(name(0), log.size(), &n, log.data());
        value.Set(Text(i, log.data(), n));
        break;
      }
      case kDeleteShader:
        gl.glDeleteShader(name(0));
        break;
      case kCreateProgram:
        value.Set(gl.glCreateProgram());
        break;
      case kAttachShader:
        gl.glAttachShader(name(0), name(1));
        break;
      case kLinkProgram:
        gl.glLinkProgram(name(0));
        break;
      case kUseProgram:
        gl.glUseProgram(name(0));
        break;
      case kAttribLocation:
        value.Set(gl.glGetAttribLocation(name(0), string(1).c_str()));
        break;
      case kBindAttribLocation:
        gl.glBindAttribLocation(name(0), num(1), string(2).c_str());
        break;
      case kUniformLocation: {
        GLint location = gl.glGetUniformLocation(name(0), string(1).c_str());
        if (location < 0)
          value.SetNull();
        else
          value.Set(location);
        break;
      }
      case kDeleteProgram:
        gl.glDeleteProgram(name(0));
        break;
      case kCreateBuffer: {
        GLuint id = 0;
        gl.glGenBuffers(1, &id);
        value.Set(id);
        break;
      }
      case kDeleteBuffer: {
        GLuint id = name(0);
        gl.glDeleteBuffers(1, &id);
        break;
      }
      case kBindBuffer:
        gl.glBindBuffer(num(0), name(1));
        break;
      case kBufferData:
      case kBufferSubData: {
        const int j = op == kBufferData ? 1 : 2;
        if (op == kBufferData && args[j]->IsNumber()) {
          // ANGLE's WebGL compatibility context robustly initializes allocated
          // storage.
          gl.glBufferData(num(0), num(j), nullptr, num(2));
        } else {
          const auto view = buffer(j);
          auto storage = view->Buffer()->GetBackingStore();
          if (!storage->Data() && view->ByteLength())
            throw std::invalid_argument("invalid ANGLE upload storage");
          auto* bytes = static_cast<const uint8_t*>(storage->Data());
          auto* data = bytes ? bytes + view->ByteOffset() : nullptr;
          if (op == kBufferData)
            gl.glBufferData(num(0), view->ByteLength(), data, num(2));
          else
            gl.glBufferSubData(num(0), num(1), view->ByteLength(), data);
        }
        break;
      }
      case kEnableArray:
        gl.glEnableVertexAttribArray(num(0));
        break;
      case kDisableArray:
        gl.glDisableVertexAttribArray(num(0));
        break;
      case kAttribPointer:
        gl.glVertexAttribPointer(num(0), num(1), num(2),
                                 args[3]->BooleanValue(i), num(4), ptr(5));
        break;
      case kUniform1f:
        if (!args[0]->IsNullOrUndefined()) gl.glUniform1f(num(0), num(1));
        break;
      case kUniform3fv: {
        auto view = buffer(1);
        if (!args[1]->IsFloat32Array() || view->ByteLength() % 12)
          throw std::invalid_argument("bad ANGLE vec3 data");
        auto storage = view->Buffer()->GetBackingStore();
        if (!args[0]->IsNullOrUndefined() && view->ByteLength())
          gl.glUniform3fv(num(0), view->ByteLength() / 12,
                          reinterpret_cast<const float*>(
                              static_cast<const uint8_t*>(storage->Data()) +
                              view->ByteOffset()));
        break;
      }
      case kDrawArrays:
        gl.glDrawArrays(num(0), num(1), num(2));
        if (a->audit) ++a->draws;
        break;
      case kDrawElements:
        gl.glDrawElements(num(0), num(1), num(2), ptr(3));
        if (a->audit) ++a->draws;
        break;
      case kClearColor:
        gl.glClearColor(num(0), num(1), num(2), num(3));
        break;
      case kClear:
        gl.glClear(num(0));
        break;
      case kViewport:
        gl.glViewport(num(0), num(1), num(2), num(3));
        break;
      case kFlush:
        gl.glFlush();
        break;
      case kFinish:
        gl.glFinish();
        break;
      case kGetError:
        value.Set(gl.glGetError());
        break;
      case kGetParameter: {
        GLint result = 0;
        auto param = GLenum(num(0));
        if (param == GL_VENDOR || param == GL_RENDERER || param == GL_VERSION ||
            param == GL_SHADING_LANGUAGE_VERSION) {
          const auto* s = gl.glGetString(param);
          if (s)
            value.Set(Text(i, reinterpret_cast<const char*>(s)));
          else
            value.SetNull();
        } else {
          // Provide enough space also for vector-valued GLES state.
          GLint params[16]{};
          if (param == GL_COMPRESSED_TEXTURE_FORMATS)
            throw std::invalid_argument("use a scalar ANGLE parameter");
          gl.glGetIntegerv(param, params);
          result = params[0];
          value.Set(result);
        }
        break;
      }
      case kRead: {
        const auto x = uint32_t(num(0)), y = uint32_t(num(1)),
                   w = uint32_t(num(2)), h = uint32_t(num(3));
        if (x > a->width || w > a->width - x || y > a->height ||
            h > a->height - y)
          throw std::invalid_argument(
              "ANGLE read region is outside the target");
        auto out = ArrayBuffer::New(i, size_t(w) * h * 4);
        gl.glReadPixels(x, y, w, h, GL_RGBA, GL_UNSIGNED_BYTE,
                        out->GetBackingStore()->Data());
        value.Set(Uint8Array::New(out, 0, size_t(w) * h * 4));
        break;
      }
      case kRenderer:
        value.Set(Text(i, a->renderer.c_str()));
        break;
      case kDiagnostics: {
        auto errors = a->device.Errors();
        auto array = Array::New(i, errors.size());
        for (uint32_t j = 0; j < errors.size(); ++j)
          if (!array
                   ->CreateDataProperty(i->GetCurrentContext(), j,
                                        Text(i, errors[j].c_str()))
                   .FromMaybe(false))
            throw std::runtime_error("ANGLE diagnostics array failed");
        value.Set(array);
        break;
      }
      case kDrawCount:
        value.Set(static_cast<double>(a->draws));
        break;
      case kMemory: {
        const auto m = a->device.Memory();
        auto result = Object::New(i);
        const auto put = [&](const char* key, uint64_t number) {
          if (!result
                   ->CreateDataProperty(i->GetCurrentContext(), Text(i, key),
                                        Number::New(i, number))
                   .FromMaybe(false))
            throw std::runtime_error("could not record ANGLE Dawn memory");
        };
        put("live_dawn_buffers", m.buffers);
        put("live_dawn_buffer_bytes", m.buffer_bytes);
        put("live_dawn_textures", m.textures);
        put("live_dawn_texture_bytes", m.texture_bytes);
        value.Set(result);
        break;
      }
      case kDispose:
        break;
    }
  });
}

void Create(const Call& args) {
  Guard(args, [&](Isolate* i) {
    auto* env = static_cast<Environment*>(args.Data().As<External>()->Value());
    if (!args[0]->IsUint32() || !args[1]->IsUint32())
      throw std::invalid_argument("invalid ANGLE target dimensions");
    const auto w = args[0].As<Uint32>()->Value(),
               h = args[1].As<Uint32>()->Value();
    if (!w || !h || w > 8192 || h > 8192)
      throw std::invalid_argument("invalid ANGLE target dimensions");
    if (!env->gl) env->gl = std::make_unique<Procs>();
    auto angle = std::make_unique<Angle>(*env, w, h, args[2]->BooleanValue(i));
    angle->Init();
    Local<Object> object;
    if (!env->type.Get(i)
             ->InstanceTemplate()
             ->NewInstance(i->GetCurrentContext())
             .ToLocal(&object))
      return;
    object->SetAlignedPointerInInternalField(0, angle.get());
    angle->js.Reset(i, object);
    angle->js.SetWeak(angle.get(), Angle::Collect,
                      WeakCallbackType::kParameter);
    env->contexts.insert(angle.get());
    angle.release();
    args.GetReturnValue().Set(object);
  });
}
}  // namespace

NODE_MODULE_INIT() {
  auto* i = context->GetIsolate();
  auto* env = new Environment(i);
  node::AddEnvironmentCleanupHook(i, Environment::Cleanup, env);
  auto type = FunctionTemplate::New(i);
  type->InstanceTemplate()->SetInternalFieldCount(1);
  auto signature = Signature::New(i, type);
  const std::pair<const char*, Op> methods[] = {
      {"createShader", kCreateShader},
      {"shaderSource", kShaderSource},
      {"compileShader", kCompileShader},
      {"getShaderParameter", kShaderParameter},
      {"getShaderInfoLog", kShaderLog},
      {"deleteShader", kDeleteShader},
      {"createProgram", kCreateProgram},
      {"attachShader", kAttachShader},
      {"linkProgram", kLinkProgram},
      {"getProgramParameter", kProgramParameter},
      {"getProgramInfoLog", kProgramLog},
      {"useProgram", kUseProgram},
      {"getAttribLocation", kAttribLocation},
      {"bindAttribLocation", kBindAttribLocation},
      {"getUniformLocation", kUniformLocation},
      {"deleteProgram", kDeleteProgram},
      {"createBuffer", kCreateBuffer},
      {"deleteBuffer", kDeleteBuffer},
      {"bindBuffer", kBindBuffer},
      {"bufferData", kBufferData},
      {"bufferSubData", kBufferSubData},
      {"enableVertexAttribArray", kEnableArray},
      {"disableVertexAttribArray", kDisableArray},
      {"vertexAttribPointer", kAttribPointer},
      {"uniform1f", kUniform1f},
      {"uniform3fv", kUniform3fv},
      {"drawArrays", kDrawArrays},
      {"drawElements", kDrawElements},
      {"clearColor", kClearColor},
      {"clear", kClear},
      {"viewport", kViewport},
      {"flush", kFlush},
      {"finish", kFinish},
      {"read", kRead},
      {"getError", kGetError},
      {"getParameter", kGetParameter},
      {"renderer", kRenderer},
      {"diagnostics", kDiagnostics},
      {"drawCount", kDrawCount},
      {"memory", kMemory},
      {"dispose", kDispose}};
  for (const auto& [name, op] : methods) {
    type->InstanceTemplate()->Set(
        Text(i, name),
        FunctionTemplate::New(i, Dispatch, Integer::New(i, op), signature));
  }
  env->type.Reset(i, type);
  const bool installed =
      exports
          ->Set(context, Text(i, "create"),
                Function::New(context, Create, External::New(i, env))
                    .ToLocalChecked())
          .FromMaybe(false);
  if (!installed)
    i->ThrowException(
        Exception::Error(Text(i, "could not install ANGLE control")));
}
