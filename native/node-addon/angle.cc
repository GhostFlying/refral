// Optional dynamic control. No Rust, Refral compiler, or fixture-specific
// programs/locations are used by this addon.
#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <EGL/eglext_angle.h>
#define GL_GLEXT_PROTOTYPES 1
#include <GLES2/gl2.h>
#include <GLES2/gl2ext.h>
#include <GLES2/gl2ext_angle.h>
#include <node.h>
#include <v8.h>

#include <algorithm>
#include <array>
#include <cctype>
#include <memory>
#include <mutex>
#include <sstream>
#include <stdexcept>
#include <string>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
#include <vector>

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
  PROC(glGetGraphicsResetStatusKHR);
  PROC(glGetIntegerv);
  PROC(glGetBooleanv);
  PROC(glGetFloatv);
  PROC(glGetShaderPrecisionFormat);
  PROC(glLineWidth);
  PROC(glPolygonOffset);
  PROC(glRequestExtensionANGLE);
  PROC(glDebugMessageCallbackKHR);
  PROC(glGenTextures);
  PROC(glDeleteTextures);
  PROC(glIsTexture);
  PROC(glActiveTexture);
  PROC(glBindTexture);
  PROC(glTexImage2D);
  PROC(glTexImage2DRobustANGLE);
  PROC(glTexSubImage2DRobustANGLE);
  PROC(glCopyTexImage2D);
  PROC(glCopyTexSubImage2D);
  PROC(glTexParameteri);
  PROC(glGenerateMipmap);
  PROC(glPixelStorei);
  PROC(glGenFramebuffers);
  PROC(glDeleteFramebuffers);
  PROC(glIsFramebuffer);
  PROC(glBindFramebuffer);
  PROC(glFramebufferTexture2D);
  PROC(glCheckFramebufferStatus);
  PROC(glGetFramebufferAttachmentParameteriv);
  PROC(glGenRenderbuffers);
  PROC(glDeleteRenderbuffers);
  PROC(glIsRenderbuffer);
  PROC(glBindRenderbuffer);
  PROC(glRenderbufferStorage);
  PROC(glGetRenderbufferParameteriv);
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
  PROC(glGetActiveAttrib);
  PROC(glGetActiveUniform);
  PROC(glDeleteProgram);
  PROC(glGenBuffers);
  PROC(glDeleteBuffers);
  PROC(glBindBuffer);
  PROC(glBufferData);
  PROC(glBufferSubData);
  PROC(glEnableVertexAttribArray);
  PROC(glDisableVertexAttribArray);
  PROC(glVertexAttribPointer);
  PROC(glVertexAttrib1f);
  PROC(glVertexAttrib2f);
  PROC(glVertexAttrib3f);
  PROC(glVertexAttrib4f);
  PROC(glVertexAttrib1fv);
  PROC(glVertexAttrib2fv);
  PROC(glVertexAttrib3fv);
  PROC(glVertexAttrib4fv);
  decltype(&::glGenVertexArraysOES) glGenVertexArraysOES =
      reinterpret_cast<decltype(&::glGenVertexArraysOES)>(
          rfAngleProc("glGenVertexArraysOES"));
  decltype(&::glBindVertexArrayOES) glBindVertexArrayOES =
      reinterpret_cast<decltype(&::glBindVertexArrayOES)>(
          rfAngleProc("glBindVertexArrayOES"));
  decltype(&::glIsVertexArrayOES) glIsVertexArrayOES =
      reinterpret_cast<decltype(&::glIsVertexArrayOES)>(
          rfAngleProc("glIsVertexArrayOES"));
  decltype(&::glDeleteVertexArraysOES) glDeleteVertexArraysOES =
      reinterpret_cast<decltype(&::glDeleteVertexArraysOES)>(
          rfAngleProc("glDeleteVertexArraysOES"));
  PROC(glUniform1f);
  PROC(glUniform1i);
  PROC(glUniform3f);
  PROC(glUniform3fv);
  PROC(glUniform4fv);
  PROC(glUniformMatrix3fv);
  PROC(glUniformMatrix4fv);
  PROC(glDrawArrays);
  PROC(glDrawElements);
  PROC(glClearColor);
  PROC(glClearDepthf);
  PROC(glClearStencil);
  PROC(glClear);
  PROC(glEnable);
  PROC(glDisable);
  PROC(glIsEnabled);
  PROC(glDepthMask);
  PROC(glDepthFunc);
  PROC(glDepthRangef);
  PROC(glStencilFunc);
  PROC(glStencilFuncSeparate);
  PROC(glStencilMask);
  PROC(glStencilMaskSeparate);
  PROC(glStencilOp);
  PROC(glStencilOpSeparate);
  PROC(glBlendFunc);
  PROC(glBlendFuncSeparate);
  PROC(glBlendEquation);
  PROC(glBlendEquationSeparate);
  PROC(glBlendColor);
  PROC(glCullFace);
  PROC(glFrontFace);
  PROC(glColorMask);
  PROC(glScissor);
  PROC(glViewport);
  PROC(glFlush);
  PROC(glFinish);
  PROC(glReadPixels);
  PROC(glReadPixelsRobustANGLE);
};
#undef PROC

// GLES2 exposes this WebGL attachment through ANGLE's WebGL context, but
// the enum declaration itself is in the GLES3 header.
constexpr GLenum kDepthStencilAttachment = 0x821a;

std::string Hex(GLenum error) {
  std::ostringstream text;
  text << "0x" << std::hex << error;
  return text.str();
}

struct Extension {
  const char* webgl;
  const char* gles;
  const char* alternate = nullptr;
};
constexpr Extension kExtensions[] = {
    {"WEBGL_depth_texture", "GL_ANGLE_depth_texture", "GL_OES_depth_texture"},
    {"OES_vertex_array_object", "GL_OES_vertex_array_object"},
    {"OES_element_index_uint", "GL_OES_element_index_uint"},
    {"EXT_blend_minmax", "GL_EXT_blend_minmax"},
    {"EXT_frag_depth", "GL_EXT_frag_depth"},
    {"EXT_sRGB", "GL_EXT_sRGB"},
    {"EXT_shader_texture_lod", "GL_EXT_shader_texture_lod"},
    {"OES_standard_derivatives", "GL_OES_standard_derivatives"},
    {"OES_texture_float", "GL_OES_texture_float"},
    {"OES_texture_float_linear", "GL_OES_texture_float_linear"},
    {"OES_fbo_render_mipmap", "GL_OES_fbo_render_mipmap"},
};

struct Angle;
enum class Backend { kDawn, kMetal };

// Metal contexts can share the same EGLDisplay, including across Node
// environments. EGL initialize/terminate are not reference counted by EGL.
std::mutex display_mutex;
std::unordered_map<EGLDisplay, size_t> display_users;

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
  Backend backend;
  std::unique_ptr<refral::Device> device;
  EGLDisplay display = EGL_NO_DISPLAY;
  EGLContext context = EGL_NO_CONTEXT;
  bool initialized = false;
  bool audit;
  bool alpha, has_depth, has_stencil;
  std::unordered_set<std::string> extensions, requestable;
  GLuint target = 0, color = 0, depth = 0;
  GLuint framebuffer = 0;
  std::unordered_set<GLuint> framebuffers;
  std::array<GLboolean, 4> color_mask{GL_TRUE, GL_TRUE, GL_TRUE, GL_TRUE};
  std::vector<GLenum> pending_errors;
  std::vector<std::string> gl_diagnostics;
  uint32_t width, height;
  uint64_t draws = 0;
  std::string renderer;
  Global<Object> js;

  Angle(Environment& e, uint32_t w, uint32_t h, bool audit, bool alpha,
        bool depth, bool stencil, Backend backend)
      : env(e),
        gl(*e.gl),
        backend(backend),
        audit(audit),
        alpha(alpha),
        has_depth(depth),
        has_stencil(stencil),
        width(w),
        height(h) {}
  void RecordError(GLenum error, const char* operation) {
    if (std::find(pending_errors.begin(), pending_errors.end(), error) ==
        pending_errors.end()) {
      pending_errors.push_back(error);
    }
    if (audit) {
      gl_diagnostics.push_back(std::string(operation) + ": " + Hex(error));
    }
  }
  GLenum GetError() {
    if (pending_errors.empty()) return gl.glGetError();
    const auto result = pending_errors.front();
    pending_errors.erase(pending_errors.begin());
    return result;
  }
  static void GL_APIENTRY DebugError(GLenum, GLenum type, GLuint id, GLenum,
                                    GLsizei length, const GLchar* message,
                                    const void* user) noexcept {
    if (type != GL_DEBUG_TYPE_ERROR_KHR) return;
    try {
      auto* angle = const_cast<Angle*>(static_cast<const Angle*>(user));
      angle->gl_diagnostics.emplace_back("ANGLE GL " + Hex(id) + ": " +
                                         std::string(message, length));
    } catch (...) {
      // A GL diagnostic must not throw through ANGLE's callback boundary.
    }
  }
  void ApplyColorMask() const {
    gl.glColorMask(color_mask[0], color_mask[1], color_mask[2],
                   (alpha || framebuffer) && color_mask[3]);
  }
  void BindFramebuffer(GLuint id) {
    const bool changes_alpha_policy =
        !alpha && ((framebuffer == 0) != (id == 0));
    gl.glBindFramebuffer(GL_FRAMEBUFFER, id ? id : target);
    framebuffer = id;
    if (changes_alpha_policy && color_mask[3]) ApplyColorMask();
  }
  bool UseUserFramebuffer(GLenum binding, const char* operation) {
    if (binding != GL_FRAMEBUFFER) {
      RecordError(GL_INVALID_ENUM, operation);
    } else if (!framebuffer) {
      RecordError(GL_INVALID_OPERATION, operation);
    } else {
      return true;
    }
    return false;
  }
  void CheckGl(const char* operation) const {
    if (const auto error = gl.glGetError(); error != GL_NO_ERROR)
      throw std::runtime_error(std::string(operation) + " returned " + Hex(error));
  }
  std::string String(GLenum pname) const {
    const auto* value = reinterpret_cast<const char*>(gl.glGetString(pname));
    return value ? value : "";
  }
  std::unordered_set<std::string> Extensions(GLenum pname) const {
    std::istringstream words(String(pname));
    std::unordered_set<std::string> result;
    for (std::string extension; words >> extension;) result.insert(extension);
    return result;
  }
  bool EnableExtension(const char* extension) {
    if (extensions.contains(extension)) return true;
    if (!requestable.contains(extension)) return false;
    gl.glRequestExtensionANGLE(extension);
    extensions = Extensions(GL_EXTENSIONS);
    return extensions.contains(extension);
  }
  bool SupportsExtension(const Extension& extension) const {
    if (std::string_view(extension.gles) == "GL_OES_vertex_array_object" &&
        !(gl.glGenVertexArraysOES && gl.glBindVertexArrayOES &&
          gl.glIsVertexArrayOES && gl.glDeleteVertexArraysOES))
      return false;
    auto supports = [&](const char* name) {
      return name && (extensions.contains(name) || requestable.contains(name));
    };
    return supports(extension.gles) || supports(extension.alternate);
  }
  void Init() {
    const char* backend_name = backend == Backend::kMetal ? "Metal" : "Dawn";
    if (backend == Backend::kMetal) {
      const EGLAttrib attrs[] = {EGL_PLATFORM_ANGLE_TYPE_ANGLE,
                                 EGL_PLATFORM_ANGLE_TYPE_METAL_ANGLE, EGL_NONE};
      display =
          gl.eglGetPlatformDisplay(EGL_PLATFORM_ANGLE_ANGLE, nullptr, attrs);
    } else {
      device = std::make_unique<refral::Device>();
      const auto& table = refral::NativeProcs();
      const EGLAttrib attrs[] = {
          EGL_PLATFORM_ANGLE_TYPE_ANGLE, EGL_PLATFORM_ANGLE_TYPE_WEBGPU_ANGLE,
          EGL_PLATFORM_ANGLE_DAWN_PROC_TABLE_ANGLE,
          reinterpret_cast<EGLAttrib>(&table),
          EGL_PLATFORM_ANGLE_WEBGPU_INSTANCE_ANGLE,
          reinterpret_cast<EGLAttrib>(device->instance()),
          EGL_PLATFORM_ANGLE_WEBGPU_DEVICE_ANGLE,
          reinterpret_cast<EGLAttrib>(device->device()), EGL_NONE};
      display =
          gl.eglGetPlatformDisplay(EGL_PLATFORM_ANGLE_ANGLE, nullptr, attrs);
    }
    auto fail_egl = [&](const char* operation) {
      throw std::runtime_error(std::string("ANGLE/") + backend_name + " " +
                               operation + " failed: " + Hex(gl.eglGetError()));
    };
    if (display == EGL_NO_DISPLAY) fail_egl("eglGetPlatformDisplay");
    {
      std::lock_guard lock(display_mutex);
      auto [it, inserted] = display_users.try_emplace(display, 0);
      if (inserted && !gl.eglInitialize(display, nullptr, nullptr)) {
        display_users.erase(it);
        fail_egl("eglInitialize");
      }
      ++it->second;
      initialized = true;
    }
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
    if (!gl.eglChooseConfig(display, format, &config, 1, &n) || n == 0)
      fail_egl("eglChooseConfig");
    const EGLint version[] = {EGL_CONTEXT_CLIENT_VERSION, 2,
                              EGL_CONTEXT_WEBGL_COMPATIBILITY_ANGLE, EGL_TRUE,
                              EGL_NONE};
    context = gl.eglCreateContext(display, config, EGL_NO_CONTEXT, version);
    if (context == EGL_NO_CONTEXT) fail_egl("eglCreateContext");
    Use();
    const auto name = String(GL_RENDERER);
    const char* expected = device ? "WebGPU" : "Metal";
    if (name.find(expected) == std::string::npos)
      throw std::runtime_error(std::string("ANGLE did not select ") +
                               backend_name + ": " + name);
    renderer = device ? device->name() + " / " + name : name;
    extensions = Extensions(GL_EXTENSIONS);
    if (extensions.contains("GL_ANGLE_request_extension"))
      requestable = Extensions(GL_REQUESTABLE_EXTENSIONS_ANGLE);
    if (!EnableExtension("GL_ANGLE_robust_client_memory"))
      throw std::runtime_error("ANGLE control needs robust client-memory texture uploads");
    if (audit && EnableExtension("GL_KHR_debug")) {
      gl.glEnable(GL_DEBUG_OUTPUT_KHR);
      gl.glEnable(GL_DEBUG_OUTPUT_SYNCHRONOUS_KHR);
      gl.glDebugMessageCallbackKHR(DebugError, this);
    }

    gl.glGenTextures(1, &color);
    gl.glBindTexture(GL_TEXTURE_2D, color);
    gl.glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, width, height, 0, GL_RGBA,
                    GL_UNSIGNED_BYTE, nullptr);
    CheckGl("glTexImage2D(default color)");
    gl.glGenFramebuffers(1, &target);
    gl.glBindFramebuffer(GL_FRAMEBUFFER, target);
    gl.glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0,
                              GL_TEXTURE_2D, color, 0);
    CheckGl("glFramebufferTexture2D(default color)");
    if (has_depth || has_stencil) {
      gl.glGenRenderbuffers(1, &depth);
      gl.glBindRenderbuffer(GL_RENDERBUFFER, depth);
      const GLenum format = has_stencil
          ? (has_depth ? GL_DEPTH_STENCIL_OES : GL_STENCIL_INDEX8)
          : (EnableExtension("GL_OES_depth24") ? GL_DEPTH_COMPONENT24_OES
                                               : GL_DEPTH_COMPONENT16);
      const GLenum attachment = has_stencil
          ? (has_depth ? kDepthStencilAttachment : GL_STENCIL_ATTACHMENT)
          : GL_DEPTH_ATTACHMENT;
      gl.glRenderbufferStorage(GL_RENDERBUFFER, format, width, height);
      CheckGl("glRenderbufferStorage(default depth/stencil)");
      gl.glFramebufferRenderbuffer(GL_FRAMEBUFFER, attachment, GL_RENDERBUFFER,
                                   depth);
      CheckGl("glFramebufferRenderbuffer(default depth/stencil)");
    }
    const GLenum status = gl.glCheckFramebufferStatus(GL_FRAMEBUFFER);
    if (status != GL_FRAMEBUFFER_COMPLETE) {
      throw std::runtime_error("glCheckFramebufferStatus(default) returned " +
                               Hex(status));
    }
    gl.glBindTexture(GL_TEXTURE_2D, 0);
    gl.glBindRenderbuffer(GL_RENDERBUFFER, 0);
    gl.glViewport(0, 0, width, height);
    gl.glClearColor(0, 0, 0, alpha ? 0 : 1);
    gl.glClear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT | GL_STENCIL_BUFFER_BIT);
    gl.glClearColor(0, 0, 0, 0);
    if (!alpha) ApplyColorMask();
    CheckGl("glClear(default framebuffer initialization)");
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
    if (initialized) {
      std::lock_guard lock(display_mutex);
      auto it = display_users.find(display);
      if (--it->second == 0) {
        gl.eglTerminate(display);
        display_users.erase(it);
      }
    }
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
  kUniform1i,
  kUniform3f,
  kUniform3fv,
  kUniform4fv,
  kUniformMatrix4fv,
  kUniformMatrix3fv,
  kAttrib1f,
  kAttrib2f,
  kAttrib3f,
  kAttrib4f,
  kAttrib1fv,
  kAttrib2fv,
  kAttrib3fv,
  kAttrib4fv,
  kCreateVao,
  kBindVao,
  kIsVao,
  kDeleteVao,
  kPrecision,
  kSupportedExtensions,
  kLineWidth,
  kPolygonOffset,
  kCreateTexture,
  kDeleteTexture,
  kIsTexture,
  kBindTexture,
  kActiveTexture,
  kTexImage2D,
  kTexSubImage2D,
  kTexParameteri,
  kGenerateMipmap,
  kCopyTexImage2D,
  kCopyTexSubImage2D,
  kPixelStorei,
  kCreateFramebuffer,
  kBindFramebuffer,
  kDeleteFramebuffer,
  kIsFramebuffer,
  kFramebufferTexture2D,
  kFramebufferRenderbuffer,
  kFramebufferStatus,
  kFramebufferAttachmentParameter,
  kCreateRenderbuffer,
  kBindRenderbuffer,
  kDeleteRenderbuffer,
  kIsRenderbuffer,
  kRenderbufferStorage,
  kRenderbufferParameter,
  kGetActiveAttrib,
  kGetActiveUniform,
  kCheckExtension,
  kDrawArrays,
  kDrawElements,
  kClearColor,
  kClearDepth,
  kClearStencil,
  kClear,
  kEnable,
  kDisable,
  kIsEnabled,
  kIsContextLost,
  kDepthMask,
  kDepthFunc,
  kDepthRange,
  kStencilFunc,
  kStencilFuncSeparate,
  kStencilMask,
  kStencilMaskSeparate,
  kStencilOp,
  kStencilOpSeparate,
  kBlendFunc,
  kBlendFuncSeparate,
  kBlendEquation,
  kBlendEquationSeparate,
  kBlendColor,
  kCullFace,
  kFrontFace,
  kColorMask,
  kScissor,
  kViewport,
  kFlush,
  kFinish,
  kRead,
  kReadPixels,
  kGetError,
  kGetParameter,
  kRenderer,
  kEnvironment,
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
    auto floats = [&](int j) {
      const auto view = buffer(j);
      if (!args[j]->IsFloat32Array())
        throw std::invalid_argument("expected normalized ANGLE float data");
      auto storage = view->Buffer()->GetBackingStore();
      const auto* base = static_cast<const uint8_t*>(storage->Data());
      const auto* data = base ? base + view->ByteOffset() : nullptr;
      return std::pair{reinterpret_cast<const float*>(data),
                       view->ByteLength() / sizeof(float)};
    };
    auto flag = [&](int j) { return args[j]->BooleanValue(i); };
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
      case kAttrib1f:
        gl.glVertexAttrib1f(num(0), num(1));
        break;
      case kAttrib2f:
        gl.glVertexAttrib2f(num(0), num(1), num(2));
        break;
      case kAttrib3f:
        gl.glVertexAttrib3f(num(0), num(1), num(2), num(3));
        break;
      case kAttrib4f:
        gl.glVertexAttrib4f(num(0), num(1), num(2), num(3), num(4));
        break;
      case kAttrib1fv:
      case kAttrib2fv:
      case kAttrib3fv:
      case kAttrib4fv: {
        const auto [data, length] = floats(1);
        const size_t width = op - kAttrib1fv + 1;
        if (length < width) {
          a->RecordError(GL_INVALID_VALUE, "glVertexAttribfv");
          break;
        }
        const auto set = std::array{gl.glVertexAttrib1fv, gl.glVertexAttrib2fv,
                                    gl.glVertexAttrib3fv, gl.glVertexAttrib4fv};
        set[width - 1](num(0), data);
        break;
      }
      case kCreateVao:
      case kBindVao:
      case kIsVao:
      case kDeleteVao: {
        if (!a->extensions.contains("GL_OES_vertex_array_object") ||
            !a->SupportsExtension(kExtensions[1])) {
          a->RecordError(GL_INVALID_OPERATION, "vertex array extension");
          break;
        }
        if (op == kCreateVao) {
          GLuint id = 0;
          gl.glGenVertexArraysOES(1, &id);
          value.Set(id);
        } else if (op == kBindVao) {
          gl.glBindVertexArrayOES(name(0));
        } else if (op == kIsVao) {
          value.Set(gl.glIsVertexArrayOES(name(0)) != GL_FALSE);
        } else {
          const auto id = name(0);
          gl.glDeleteVertexArraysOES(1, &id);
        }
        break;
      }
      case kUniform1f:
        if (!args[0]->IsNullOrUndefined()) gl.glUniform1f(num(0), num(1));
        break;
      case kUniform1i:
        if (!args[0]->IsNullOrUndefined())
          gl.glUniform1i(num(0), args[1]->IsBoolean() ? flag(1) : num(1));
        break;
      case kUniform3f:
        if (!args[0]->IsNullOrUndefined())
          gl.glUniform3f(num(0), num(1), num(2), num(3));
        break;
      case kUniform3fv:
      case kUniform4fv:
      case kUniformMatrix3fv:
      case kUniformMatrix4fv: {
        if (args[0]->IsNullOrUndefined()) break;
        const bool matrix = op == kUniformMatrix3fv || op == kUniformMatrix4fv;
        const size_t stride = op == kUniform3fv         ? 3
                              : op == kUniform4fv       ? 4
                              : op == kUniformMatrix3fv ? 9
                                                        : 16;
        const auto [data, length] = floats(matrix ? 2 : 1);
        if (length % stride || (matrix && flag(1))) {
          a->RecordError(GL_INVALID_VALUE, "glUniform float list");
          break;
        }
        const auto count = length / stride;
        if (op == kUniform3fv)
          gl.glUniform3fv(num(0), count, data);
        else if (op == kUniform4fv)
          gl.glUniform4fv(num(0), count, data);
        else if (op == kUniformMatrix3fv)
          gl.glUniformMatrix3fv(num(0), count, GL_FALSE, data);
        else
          gl.glUniformMatrix4fv(num(0), count, GL_FALSE, data);
        break;
      }
      case kCreateTexture: {
        GLuint id = 0;
        gl.glGenTextures(1, &id);
        value.Set(id);
        break;
      }
      case kDeleteTexture: {
        const GLuint id = name(0);
        if (id != a->color) gl.glDeleteTextures(1, &id);
        break;
      }
      case kIsTexture: {
        const GLuint id = name(0);
        value.Set(id != a->color && gl.glIsTexture(id));
        break;
      }
      case kBindTexture: {
        const GLuint id = name(1);
        if (id == a->color) {
          a->RecordError(GL_INVALID_OPERATION, "glBindTexture");
        } else {
          gl.glBindTexture(num(0), id);
        }
        break;
      }
      case kActiveTexture:
        gl.glActiveTexture(num(0));
        break;
      case kTexImage2D:
      case kTexSubImage2D: {
        std::shared_ptr<BackingStore> storage;
        const uint8_t* data = nullptr;
        size_t bytes = 0;
        if (!args[8]->IsNullOrUndefined()) {
          const auto view = buffer(8);
          storage = view->Buffer()->GetBackingStore();
          bytes = view->ByteLength();
          if (bytes > INT32_MAX || view->Buffer()->WasDetached() ||
              storage->IsShared() || storage->IsResizableByUserJavaScript())
            throw std::invalid_argument("invalid ANGLE pixel storage");
          // A zero-length source is still a non-null client upload.
          static constexpr uint8_t kEmpty = 0;
          data = bytes ? static_cast<const uint8_t*>(storage->Data()) +
                             view->ByteOffset() : &kEmpty;
        }
        if (op == kTexImage2D)
          gl.glTexImage2DRobustANGLE(num(0), num(1), num(2), num(3), num(4),
                                    num(5), num(6), num(7), bytes, data);
        else
          gl.glTexSubImage2DRobustANGLE(num(0), num(1), num(2), num(3), num(4),
                                       num(5), num(6), num(7), bytes, data);
        break;
      }
      case kTexParameteri:
        gl.glTexParameteri(num(0), num(1), num(2));
        break;
      case kGenerateMipmap:
        gl.glGenerateMipmap(num(0));
        break;
      case kCopyTexImage2D:
        gl.glCopyTexImage2D(num(0), num(1), num(2), num(3), num(4), num(5),
                            num(6), num(7));
        break;
      case kCopyTexSubImage2D:
        gl.glCopyTexSubImage2D(num(0), num(1), num(2), num(3), num(4), num(5),
                               num(6), num(7));
        break;
      case kPixelStorei:
        gl.glPixelStorei(num(0), num(1));
        break;
      case kCreateFramebuffer: {
        GLuint id = 0;
        gl.glGenFramebuffers(1, &id);
        if (id) {
          a->framebuffers.insert(id);
          value.Set(id);
        } else {
          value.SetNull();
        }
        break;
      }
      case kBindFramebuffer: {
        const GLuint id = name(1);
        if (num(0) != GL_FRAMEBUFFER) {
          a->RecordError(GL_INVALID_ENUM, "glBindFramebuffer");
        } else if (id && !a->framebuffers.contains(id)) {
          a->RecordError(GL_INVALID_OPERATION, "glBindFramebuffer");
        } else {
          a->BindFramebuffer(id);
        }
        break;
      }
      case kDeleteFramebuffer: {
        const GLuint id = name(0);
        if (a->framebuffers.erase(id)) {
          gl.glDeleteFramebuffers(1, &id);
          if (a->framebuffer == id) a->BindFramebuffer(0);
        }
        break;
      }
      case kIsFramebuffer: {
        const GLuint id = name(0);
        value.Set(a->framebuffers.contains(id) && gl.glIsFramebuffer(id));
        break;
      }
      case kFramebufferTexture2D: {
        const GLuint id = name(3);
        if (id == a->color) {
          a->RecordError(GL_INVALID_OPERATION, "glFramebufferTexture2D");
        } else if (a->UseUserFramebuffer(num(0), "glFramebufferTexture2D")) {
          gl.glFramebufferTexture2D(GL_FRAMEBUFFER, num(1), num(2), id, num(4));
        }
        break;
      }
      case kFramebufferRenderbuffer: {
        const GLuint id = name(3);
        if (id && id == a->depth) {
          a->RecordError(GL_INVALID_OPERATION, "glFramebufferRenderbuffer");
        } else if (a->UseUserFramebuffer(num(0), "glFramebufferRenderbuffer")) {
          gl.glFramebufferRenderbuffer(GL_FRAMEBUFFER, num(1), num(2), id);
        }
        break;
      }
      case kFramebufferStatus:
        value.Set(gl.glCheckFramebufferStatus(num(0)));
        break;
      case kFramebufferAttachmentParameter: {
        if (!a->UseUserFramebuffer(num(0),
                                   "glGetFramebufferAttachmentParameteriv")) {
          value.SetNull();
          break;
        }
        const GLenum pname = num(2);
        GLint result = -1;
        gl.glGetFramebufferAttachmentParameteriv(GL_FRAMEBUFFER, num(1), pname,
                                                 &result);
        if (result == -1 ||
            (pname == GL_FRAMEBUFFER_ATTACHMENT_OBJECT_NAME && !result)) {
          value.SetNull();
        } else {
          value.Set(result);
        }
        break;
      }
      case kCreateRenderbuffer: {
        GLuint id = 0;
        gl.glGenRenderbuffers(1, &id);
        if (id) {
          value.Set(id);
        } else {
          value.SetNull();
        }
        break;
      }
      case kBindRenderbuffer: {
        const GLuint id = name(1);
        if (id && id == a->depth) {
          a->RecordError(GL_INVALID_OPERATION, "glBindRenderbuffer");
        } else {
          gl.glBindRenderbuffer(num(0), id);
        }
        break;
      }
      case kDeleteRenderbuffer: {
        const GLuint id = name(0);
        if (id != a->depth) gl.glDeleteRenderbuffers(1, &id);
        break;
      }
      case kIsRenderbuffer: {
        const GLuint id = name(0);
        value.Set(id != a->depth && gl.glIsRenderbuffer(id));
        break;
      }
      case kRenderbufferStorage:
        gl.glRenderbufferStorage(num(0), num(1), num(2), num(3));
        break;
      case kRenderbufferParameter: {
        const GLenum pname = num(1);
        GLint result = -1;
        gl.glGetRenderbufferParameteriv(num(0), pname, &result);
        if (pname == GL_RENDERBUFFER_INTERNAL_FORMAT &&
            result == GL_DEPTH24_STENCIL8_OES) {
          result = GL_DEPTH_STENCIL_OES;
        }
        if (result == -1) {
          value.SetNull();
        } else {
          value.Set(result);
        }
        break;
      }
      case kGetActiveAttrib:
      case kGetActiveUniform: {
        const auto program = name(0);
        GLint capacity = 0, size = 0;
        GLenum type = 0;
        GLsizei length = 0;
        gl.glGetProgramiv(program, op == kGetActiveAttrib ?
            GL_ACTIVE_ATTRIBUTE_MAX_LENGTH : GL_ACTIVE_UNIFORM_MAX_LENGTH, &capacity);
        std::string field(capacity > 0 ? capacity : 1, '\0');
        const auto get = op == kGetActiveAttrib ? gl.glGetActiveAttrib : gl.glGetActiveUniform;
        get(program, num(1), field.size(), &length, &size, &type, field.data());
        if (!length) value.SetNull();
        else {
          auto result = Object::New(i);
          const auto ctx = i->GetCurrentContext();
          if (!result->CreateDataProperty(ctx, Text(i, "name"), Text(i, field.data(), length)).FromMaybe(false) ||
              !result->CreateDataProperty(ctx, Text(i, "size"), Integer::New(i, size)).FromMaybe(false) ||
              !result->CreateDataProperty(ctx, Text(i, "type"), Integer::NewFromUnsigned(i, type)).FromMaybe(false))
            throw std::runtime_error("ANGLE reflection result failed");
          value.Set(result);
        }
        break;
      }
      case kCheckExtension: {
        const auto requested = string(0);
        bool enabled = false;
        for (const auto& extension : kExtensions) {
          std::string key(extension.webgl);
          std::transform(key.begin(), key.end(), key.begin(),
                         [](unsigned char c) { return std::tolower(c); });
          if (requested != key || !a->SupportsExtension(extension)) continue;
          enabled =
              a->EnableExtension(extension.gles) ||
              (extension.alternate && a->EnableExtension(extension.alternate));
          break;
        }
        value.Set(enabled);
        break;
      }
      case kSupportedExtensions: {
        auto result = Array::New(i);
        uint32_t index = 0;
        for (const auto& extension : kExtensions) {
          if (a->SupportsExtension(extension) &&
              !result
                   ->CreateDataProperty(i->GetCurrentContext(), index++,
                                        Text(i, extension.webgl))
                   .FromMaybe(false))
            throw std::runtime_error("ANGLE extension list failed");
        }
        value.Set(result);
        break;
      }
      case kPrecision: {
        GLint range[2]{}, precision = 0;
        gl.glGetShaderPrecisionFormat(num(0), num(1), range, &precision);
        auto result = Object::New(i);
        auto set = [&](const char* key, GLint n) {
          return result
              ->CreateDataProperty(i->GetCurrentContext(), Text(i, key),
                                   Integer::New(i, n))
              .FromMaybe(false);
        };
        if (!set("rangeMin", range[0]) || !set("rangeMax", range[1]) ||
            !set("precision", precision))
          throw std::runtime_error("ANGLE precision result failed");
        value.Set(result);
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
      case kClearDepth: gl.glClearDepthf(num(0)); break;
      case kClearStencil: gl.glClearStencil(num(0)); break;
      case kClear:
        gl.glClear(num(0));
        break;
      case kEnable: gl.glEnable(num(0)); break;
      case kDisable: gl.glDisable(num(0)); break;
      case kIsEnabled: value.Set(gl.glIsEnabled(num(0)) != GL_FALSE); break;
      case kIsContextLost:
        value.Set(a->device ? a->device->Lost()
                            : (a->EnableExtension("GL_KHR_robustness") &&
                               gl.glGetGraphicsResetStatusKHR() != GL_NO_ERROR));
        break;
      case kDepthMask: gl.glDepthMask(flag(0)); break;
      case kDepthFunc: gl.glDepthFunc(num(0)); break;
      case kDepthRange: gl.glDepthRangef(num(0), num(1)); break;
      case kStencilFunc: gl.glStencilFunc(num(0), num(1), num(2)); break;
      case kStencilFuncSeparate:
        gl.glStencilFuncSeparate(num(0), num(1), num(2), num(3));
        break;
      case kStencilMask: gl.glStencilMask(num(0)); break;
      case kStencilMaskSeparate: gl.glStencilMaskSeparate(num(0), num(1)); break;
      case kStencilOp: gl.glStencilOp(num(0), num(1), num(2)); break;
      case kStencilOpSeparate:
        gl.glStencilOpSeparate(num(0), num(1), num(2), num(3));
        break;
      case kBlendFunc: gl.glBlendFunc(num(0), num(1)); break;
      case kBlendFuncSeparate: gl.glBlendFuncSeparate(num(0), num(1), num(2), num(3)); break;
      case kBlendEquation: gl.glBlendEquation(num(0)); break;
      case kBlendEquationSeparate: gl.glBlendEquationSeparate(num(0), num(1)); break;
      case kBlendColor: gl.glBlendColor(num(0), num(1), num(2), num(3)); break;
      case kLineWidth:
        gl.glLineWidth(num(0));
        break;
      case kPolygonOffset:
        gl.glPolygonOffset(num(0), num(1));
        break;
      case kCullFace: gl.glCullFace(num(0)); break;
      case kFrontFace: gl.glFrontFace(num(0)); break;
      case kColorMask:
        for (int j = 0; j < 4; ++j) a->color_mask[j] = flag(j);
        a->ApplyColorMask();
        break;
      case kScissor: gl.glScissor(num(0), num(1), num(2), num(3)); break;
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
        value.Set(a->GetError());
        break;
      case kGetParameter: {
        const auto param = GLenum(num(0));
        if (param == GL_FRAMEBUFFER_BINDING) {
          if (a->framebuffer) value.Set(a->framebuffer);
          else value.SetNull();
        } else if (param == GL_RENDERBUFFER_BINDING ||
                   param == GL_TEXTURE_BINDING_2D ||
                   param == GL_TEXTURE_BINDING_CUBE_MAP) {
          GLint result = 0;
          gl.glGetIntegerv(param, &result);
          if (!result || (param == GL_RENDERBUFFER_BINDING &&
                          GLuint(result) == a->depth) ||
              (param == GL_TEXTURE_BINDING_2D && GLuint(result) == a->color)) {
            value.SetNull();
          } else {
            value.Set(result);
          }
        } else if (!a->framebuffer &&
                   ((param == GL_ALPHA_BITS && !a->alpha) ||
                    (param == GL_DEPTH_BITS && !a->has_depth) ||
                    (param == GL_STENCIL_BITS && !a->has_stencil))) {
          value.Set(0);
        } else if (param == GL_VENDOR || param == GL_RENDERER ||
                   param == GL_VERSION || param == GL_SHADING_LANGUAGE_VERSION) {
          const auto* s = gl.glGetString(param);
          if (s)
            value.Set(Text(i, reinterpret_cast<const char*>(s)));
          else
            value.SetNull();
        } else if (param == GL_DEPTH_WRITEMASK || param == GL_BLEND ||
                   param == GL_CULL_FACE || param == GL_DEPTH_TEST ||
                   param == GL_SCISSOR_TEST || param == GL_STENCIL_TEST) {
          GLboolean result = GL_FALSE;
          gl.glGetBooleanv(param, &result);
          value.Set(result != GL_FALSE);
        } else if (param == GL_COLOR_WRITEMASK) {
          auto result = Array::New(i, 4);
          for (size_t j = 0; j < 4; ++j) {
            if (!result
                     ->CreateDataProperty(i->GetCurrentContext(), j,
                                          Boolean::New(i, a->color_mask[j]))
                     .FromMaybe(false)) {
              throw std::runtime_error("ANGLE color mask result failed");
            }
          }
          value.Set(result);
        } else if (param == GL_DEPTH_CLEAR_VALUE) {
          GLfloat result = 0;
          gl.glGetFloatv(param, &result);
          value.Set(result);
        } else if (param == GL_DEPTH_RANGE || param == GL_BLEND_COLOR ||
                   param == GL_COLOR_CLEAR_VALUE) {
          const size_t count = param == GL_DEPTH_RANGE ? 2 : 4;
          auto storage = ArrayBuffer::New(i, count * sizeof(GLfloat));
          gl.glGetFloatv(param, static_cast<GLfloat*>(storage->GetBackingStore()->Data()));
          value.Set(Float32Array::New(storage, 0, count));
        } else if (param == GL_VIEWPORT || param == GL_SCISSOR_BOX ||
                   param == GL_MAX_VIEWPORT_DIMS) {
          const size_t count = param == GL_MAX_VIEWPORT_DIMS ? 2 : 4;
          auto storage = ArrayBuffer::New(i, count * sizeof(GLint));
          gl.glGetIntegerv(param, static_cast<GLint*>(storage->GetBackingStore()->Data()));
          value.Set(Int32Array::New(storage, 0, count));
        } else {
          GLint params[16]{};
          if (param == GL_COMPRESSED_TEXTURE_FORMATS)
            throw std::invalid_argument("use a scalar ANGLE parameter");
          gl.glGetIntegerv(param, params);
          value.Set(params[0]);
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
        // The fixture's canvas capture reads the logical default without
        // changing the current user framebuffer or its mask.
        if (a->framebuffer) gl.glBindFramebuffer(GL_FRAMEBUFFER, a->target);
        GLint pack = 4;
        gl.glGetIntegerv(GL_PACK_ALIGNMENT, &pack);
        gl.glPixelStorei(GL_PACK_ALIGNMENT, 1);
        gl.glReadPixels(x, y, w, h, GL_RGBA, GL_UNSIGNED_BYTE,
                        out->GetBackingStore()->Data());
        gl.glPixelStorei(GL_PACK_ALIGNMENT, pack);
        if (a->framebuffer) {
          gl.glBindFramebuffer(GL_FRAMEBUFFER, a->framebuffer);
        }
        value.Set(Uint8Array::New(out, 0, size_t(w) * h * 4));
        break;
      }
      case kReadPixels: {
        if (args[6]->IsNullOrUndefined()) {
          a->RecordError(GL_INVALID_VALUE, "glReadPixels");
          break;
        }
        const auto pixels = buffer(6);
        auto array = pixels->Buffer();
        const auto storage = array->GetBackingStore();
        if (array->WasDetached() || storage->IsResizableByUserJavaScript()) {
          throw std::invalid_argument("invalid ANGLE readPixels destination");
        }
        if ((!args[6]->IsUint8Array() && !args[6]->IsUint8ClampedArray()) ||
            pixels->ByteLength() > INT32_MAX) {
          a->RecordError(GL_INVALID_OPERATION, "glReadPixels");
          break;
        }
        auto x = args[0]->Int32Value(i->GetCurrentContext());
        auto y = args[1]->Int32Value(i->GetCurrentContext());
        auto w = args[2]->Int32Value(i->GetCurrentContext());
        auto h = args[3]->Int32Value(i->GetCurrentContext());
        if (x.IsNothing() || y.IsNothing() || w.IsNothing() || h.IsNothing()) {
          return;
        }
        auto* data = static_cast<uint8_t*>(storage->Data());
        gl.glReadPixelsRobustANGLE(x.FromJust(), y.FromJust(), w.FromJust(),
                                  h.FromJust(), num(4), num(5),
                                  pixels->ByteLength(), nullptr, nullptr, nullptr,
                                  data ? data + pixels->ByteOffset() : nullptr);
        break;
      }
      case kRenderer:
        value.Set(Text(i, a->renderer.c_str()));
        break;
      case kEnvironment: {
        auto result = Object::New(i);
        const auto ctx = i->GetCurrentContext();
        const auto put = [&](const char* key, Local<Value> data) {
          if (!result->CreateDataProperty(ctx, Text(i, key), data)
                   .FromMaybe(false)) {
            throw std::runtime_error("could not record ANGLE environment");
          }
        };
        const auto list = [&](GLenum pname) {
          const auto words = a->Extensions(pname);
          std::vector<std::string> sorted(words.begin(), words.end());
          std::sort(sorted.begin(), sorted.end());
          auto array = Array::New(i, sorted.size());
          for (uint32_t j = 0; j < sorted.size(); ++j) {
            if (!array->CreateDataProperty(ctx, j, Text(i, sorted[j].c_str()))
                     .FromMaybe(false))
              throw std::runtime_error("could not record ANGLE extensions");
          }
          return array;
        };
        put("backend", Text(i, a->device ? "dawn" : "metal"));
        put("glRenderer", Text(i, a->String(GL_RENDERER).c_str()));
        put("glVersion", Text(i, a->String(GL_VERSION).c_str()));
        put("glVendor", Text(i, a->String(GL_VENDOR).c_str()));
        put("enabledExtensions", list(GL_EXTENSIONS));
        put("requestableExtensions",
            a->extensions.contains("GL_ANGLE_request_extension")
                ? list(GL_REQUESTABLE_EXTENSIONS_ANGLE)
                : Array::New(i));
        value.Set(result);
        break;
      }
      case kDiagnostics: {
        auto errors =
            a->device ? a->device->Errors() : std::vector<std::string>{};
        errors.insert(errors.end(), a->gl_diagnostics.begin(),
                      a->gl_diagnostics.end());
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
        auto result = Object::New(i);
        if (!a->device) {
          value.Set(result);
          break;
        }
        const auto m = a->device->Memory();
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
    const auto selected = args[6]->IsUndefined() ? "dawn" : Code(i, args[6]);
    if (selected != "dawn" && selected != "metal")
      throw std::invalid_argument("invalid ANGLE backend");
    if (!env->gl) env->gl = std::make_unique<Procs>();
    auto angle = std::make_unique<Angle>(
        *env, w, h, args[2]->BooleanValue(i),
        args[3]->IsUndefined() || args[3]->BooleanValue(i),
        args[4]->IsUndefined() || args[4]->BooleanValue(i),
        args[5]->BooleanValue(i),
        selected == "metal" ? Backend::kMetal : Backend::kDawn);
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
      {"uniform1i", kUniform1i},
      {"uniform3f", kUniform3f},
      {"uniform3fv", kUniform3fv},
      {"uniform4fv", kUniform4fv},
      {"uniformMatrix4fv", kUniformMatrix4fv},
      {"createTexture", kCreateTexture},
      {"deleteTexture", kDeleteTexture},
      {"bindTexture", kBindTexture},
      {"activeTexture", kActiveTexture},
      {"texImage2D", kTexImage2D},
      {"texSubImage2D", kTexSubImage2D},
      {"texParameteri", kTexParameteri},
      {"generateMipmap", kGenerateMipmap},
      {"pixelStorei", kPixelStorei},
      {"getActiveAttrib", kGetActiveAttrib},
      {"getActiveUniform", kGetActiveUniform},
      {"enableExtensionForControl", kCheckExtension},
      {"drawArrays", kDrawArrays},
      {"drawElements", kDrawElements},
      {"clearColor", kClearColor},
      {"clearDepth", kClearDepth},
      {"clear", kClear},
      {"enable", kEnable},
      {"disable", kDisable},
      {"depthMask", kDepthMask},
      {"depthFunc", kDepthFunc},
      {"depthRange", kDepthRange},
      {"blendFunc", kBlendFunc},
      {"blendFuncSeparate", kBlendFuncSeparate},
      {"blendEquation", kBlendEquation},
      {"blendEquationSeparate", kBlendEquationSeparate},
      {"blendColor", kBlendColor},
      {"cullFace", kCullFace},
      {"frontFace", kFrontFace},
      {"colorMask", kColorMask},
      {"scissor", kScissor},
      {"viewport", kViewport},
      {"flush", kFlush},
      {"finish", kFinish},
      {"read", kRead},
      {"getError", kGetError},
      {"getParameter", kGetParameter},
      {"renderer", kRenderer},
      {"environment", kEnvironment},
      {"diagnostics", kDiagnostics},
      {"drawCount", kDrawCount},
      {"memory", kMemory},
      {"dispose", kDispose}};
  for (const auto& [name, op] : methods) {
    type->InstanceTemplate()->Set(
        Text(i, name),
        FunctionTemplate::New(i, Dispatch, Integer::New(i, op), signature));
  }
  const std::pair<const char*, Op> extended_methods[] = {
      {"createFramebuffer", kCreateFramebuffer},
      {"bindFramebuffer", kBindFramebuffer},
      {"deleteFramebuffer", kDeleteFramebuffer},
      {"isFramebuffer", kIsFramebuffer},
      {"framebufferTexture2D", kFramebufferTexture2D},
      {"framebufferRenderbuffer", kFramebufferRenderbuffer},
      {"getFramebufferAttachmentParameter", kFramebufferAttachmentParameter},
      {"checkFramebufferStatus", kFramebufferStatus},
      {"createRenderbuffer", kCreateRenderbuffer},
      {"bindRenderbuffer", kBindRenderbuffer},
      {"deleteRenderbuffer", kDeleteRenderbuffer},
      {"isRenderbuffer", kIsRenderbuffer},
      {"renderbufferStorage", kRenderbufferStorage},
      {"getRenderbufferParameter", kRenderbufferParameter},
      {"copyTexImage2D", kCopyTexImage2D},
      {"copyTexSubImage2D", kCopyTexSubImage2D},
      {"isTexture", kIsTexture},
      {"isContextLost", kIsContextLost},
      {"isEnabled", kIsEnabled},
      {"clearStencil", kClearStencil},
      {"stencilFunc", kStencilFunc},
      {"stencilFuncSeparate", kStencilFuncSeparate},
      {"stencilMask", kStencilMask},
      {"stencilMaskSeparate", kStencilMaskSeparate},
      {"stencilOp", kStencilOp},
      {"stencilOpSeparate", kStencilOpSeparate},
      {"readPixels", kReadPixels},
      {"uniformMatrix3fv", kUniformMatrix3fv},
      {"vertexAttrib1f", kAttrib1f},
      {"vertexAttrib2f", kAttrib2f},
      {"vertexAttrib3f", kAttrib3f},
      {"vertexAttrib4f", kAttrib4f},
      {"vertexAttrib1fv", kAttrib1fv},
      {"vertexAttrib2fv", kAttrib2fv},
      {"vertexAttrib3fv", kAttrib3fv},
      {"vertexAttrib4fv", kAttrib4fv},
      {"createVertexArrayOES", kCreateVao},
      {"bindVertexArrayOES", kBindVao},
      {"isVertexArrayOES", kIsVao},
      {"deleteVertexArrayOES", kDeleteVao},
      {"getShaderPrecisionFormat", kPrecision},
      {"getSupportedExtensions", kSupportedExtensions},
      {"lineWidth", kLineWidth},
      {"polygonOffset", kPolygonOffset},
  };
  for (const auto& [name, op] : extended_methods) {
    type->PrototypeTemplate()->Set(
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
