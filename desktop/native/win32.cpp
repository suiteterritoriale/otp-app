// Windows part of the desktop key store, loaded by desktop/src/main.ts.
//
// The key is a Windows Hello credential (KeyCredentialManager): an RSA key
// kept by the TPM that only signs after the user verified (face, fingerprint
// or PIN). useKey() returns the signature of a fixed challenge, from which
// main.ts derives the key encryption key (desktop/src/keystore.ts).
//
// Built by scripts/desktop.mjs with MSVC against Node-API only (no node-gyp).

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <delayimp.h>
#include <node_api.h>

#include <winrt/base.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Security.Credentials.h>
#include <winrt/Windows.Security.Cryptography.h>
#include <winrt/Windows.Storage.Streams.h>

#include <atomic>
#include <cstring>
#include <string>
#include <thread>
#include <vector>

using winrt::Windows::Security::Credentials::KeyCredentialCreationOption;
using winrt::Windows::Security::Credentials::KeyCredentialManager;
using winrt::Windows::Security::Credentials::KeyCredentialStatus;
using winrt::Windows::Security::Cryptography::CryptographicBuffer;

namespace {

const wchar_t kCredentialName[] = L"fr.gouv.anct.suite.totp.vault";
constexpr size_t kMaxChallengeBytes = 1024;
constexpr size_t kMaxTextChars = 1024;

enum class Operation { Available, Create, Use, Delete };

struct Job {
  napi_async_work work = nullptr;
  napi_deferred deferred = nullptr;
  Operation op = Operation::Available;
  std::vector<uint8_t> challenge;
  // Results, set on the worker thread.
  const char* code = nullptr;  // nullptr on success
  std::string message;
  bool available = false;
  std::vector<uint8_t> result;
};

void Fail(Job* job, const char* code, std::string message) {
  job->code = code;
  job->message = std::move(message);
}

const char* CodeOf(KeyCredentialStatus status) {
  switch (status) {
    case KeyCredentialStatus::UserCanceled:
    case KeyCredentialStatus::UserPrefersPassword:
      return "CANCELLED";
    case KeyCredentialStatus::NotFound:
      // The PIN was reset or Windows Hello removed: the key is gone.
      return "KEY_INVALIDATED";
    default:
      return "FAILED";
  }
}

// Windows Hello opens its dialog behind the windows of desktop apps: bring it
// to the front while the operation runs.
class PromptFocus {
 public:
  PromptFocus()
      : thread_([this] {
          for (int i = 0; i < 50 && !done_; ++i) {
            HWND prompt = FindWindowW(L"Credential Dialog Xaml Host", nullptr);
            if (prompt != nullptr) {
              SetForegroundWindow(prompt);
              return;
            }
            Sleep(100);
          }
        }) {}
  ~PromptFocus() {
    done_ = true;
    thread_.join();
  }
  PromptFocus(const PromptFocus&) = delete;
  PromptFocus& operator=(const PromptFocus&) = delete;

 private:
  std::atomic<bool> done_{false};
  std::thread thread_;
};

void UseKey(Job* job) {
  auto opened = KeyCredentialManager::OpenAsync(kCredentialName).get();
  if (opened.Status() != KeyCredentialStatus::Success) {
    Fail(job, CodeOf(opened.Status()), "Windows Hello key unavailable");
    return;
  }
  PromptFocus focus;
  auto signature = opened.Credential().RequestSignAsync(CryptographicBuffer::CreateFromByteArray(job->challenge)).get();
  if (signature.Status() != KeyCredentialStatus::Success) {
    Fail(job, CodeOf(signature.Status()), "Windows Hello signature failed");
    return;
  }
  winrt::com_array<uint8_t> bytes;
  CryptographicBuffer::CopyToByteArray(signature.Result(), bytes);
  job->result.assign(bytes.begin(), bytes.end());
  SecureZeroMemory(bytes.data(), bytes.size());
}

void Execute(napi_env, void* data) {
  auto* job = static_cast<Job*>(data);
  try {
    winrt::init_apartment(winrt::apartment_type::multi_threaded);
  } catch (winrt::hresult_error const&) {
    // Thread pool thread already initialized.
  }
  try {
    switch (job->op) {
      case Operation::Available:
        job->available = KeyCredentialManager::IsSupportedAsync().get();
        break;
      case Operation::Create: {
        if (!KeyCredentialManager::IsSupportedAsync().get()) {
          Fail(job, "NOT_SECURE", "Windows Hello is not set up");
          break;
        }
        PromptFocus focus;
        auto created =
            KeyCredentialManager::RequestCreateAsync(kCredentialName, KeyCredentialCreationOption::ReplaceExisting).get();
        if (created.Status() != KeyCredentialStatus::Success) {
          Fail(job, CodeOf(created.Status()), "Windows Hello key creation failed");
        }
        break;
      }
      case Operation::Use:
        UseKey(job);
        break;
      case Operation::Delete:
        try {
          KeyCredentialManager::DeleteAsync(kCredentialName).get();
        } catch (winrt::hresult_error const&) {
          // No key to delete.
        }
        break;
    }
  } catch (winrt::hresult_error const& error) {
    Fail(job, "FAILED", winrt::to_string(error.message()));
  }
}

void Complete(napi_env env, napi_status status, void* data) {
  auto* job = static_cast<Job*>(data);
  if (status != napi_ok) Fail(job, "FAILED", "Operation not run");
  napi_value result = nullptr;
  if (job->code != nullptr) {
    napi_value code;
    napi_value message;
    napi_create_string_utf8(env, job->code, NAPI_AUTO_LENGTH, &code);
    napi_create_string_utf8(env, job->message.c_str(), job->message.size(), &message);
    napi_create_error(env, code, message, &result);
    napi_reject_deferred(env, job->deferred, result);
  } else {
    switch (job->op) {
      case Operation::Available:
        napi_get_boolean(env, job->available, &result);
        break;
      case Operation::Use:
        napi_create_buffer_copy(env, job->result.size(), job->result.data(), nullptr, &result);
        break;
      default:
        napi_get_undefined(env, &result);
    }
    napi_resolve_deferred(env, job->deferred, result);
  }
  if (!job->result.empty()) SecureZeroMemory(job->result.data(), job->result.size());
  napi_delete_async_work(env, job->work);
  delete job;
}

napi_value Start(napi_env env, Job* job) {
  napi_value promise;
  napi_value name;
  napi_create_promise(env, &job->deferred, &promise);
  napi_create_string_utf8(env, "lst_native", NAPI_AUTO_LENGTH, &name);
  napi_create_async_work(env, nullptr, name, Execute, Complete, job, &job->work);
  napi_queue_async_work(env, job->work);
  return promise;
}

Job* NewJob(Operation op) {
  auto* job = new Job();
  job->op = op;
  return job;
}

napi_value IsAvailable(napi_env env, napi_callback_info) { return Start(env, NewJob(Operation::Available)); }

napi_value CreateKey(napi_env env, napi_callback_info) { return Start(env, NewJob(Operation::Create)); }

napi_value DeleteKey(napi_env env, napi_callback_info) { return Start(env, NewJob(Operation::Delete)); }

// useKey(reason: string, challenge: Buffer): Windows Hello shows its own text,
// the reason is only used on macOS.
napi_value UseKeyCall(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  bool isBuffer = false;
  void* bytes = nullptr;
  size_t length = 0;
  if (argc < 2 || napi_is_buffer(env, argv[1], &isBuffer) != napi_ok || !isBuffer ||
      napi_get_buffer_info(env, argv[1], &bytes, &length) != napi_ok || length == 0 || length > kMaxChallengeBytes) {
    napi_throw_type_error(env, "FAILED", "challenge must be a non-empty Buffer");
    return nullptr;
  }
  Job* job = NewJob(Operation::Use);
  const auto* begin = static_cast<const uint8_t*>(bytes);
  job->challenge.assign(begin, begin + length);
  return Start(env, job);
}

// A message-only window owning the clipboard: with no owner,
// SetClipboardData fails after EmptyClipboard.
HWND ClipboardOwner() {
  static HWND window =
      CreateWindowExW(0, L"STATIC", L"", 0, 0, 0, 0, 0, HWND_MESSAGE, nullptr, GetModuleHandleW(nullptr), nullptr);
  return window;
}

bool SetDword(UINT format, DWORD value) {
  HGLOBAL memory = GlobalAlloc(GMEM_MOVEABLE, sizeof(DWORD));
  if (memory == nullptr) return false;
  *static_cast<DWORD*>(GlobalLock(memory)) = value;
  GlobalUnlock(memory);
  if (SetClipboardData(format, memory) == nullptr) {
    GlobalFree(memory);
    return false;
  }
  return true;
}

// Excluded from clipboard history (Win+V), the cloud clipboard and clipboard
// monitors that honor the formats documented by Microsoft.
napi_value WriteSensitiveText(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  size_t length = 0;
  if (argc < 1 || napi_get_value_string_utf16(env, argv[0], nullptr, 0, &length) != napi_ok || length > kMaxTextChars) {
    napi_throw_type_error(env, "FAILED", "text must be a short string");
    return nullptr;
  }
  std::vector<char16_t> text(length + 1, u'\0');
  napi_get_value_string_utf16(env, argv[0], text.data(), text.size(), &length);
  const size_t bytes = (length + 1) * sizeof(char16_t);

  bool opened = false;
  for (int attempt = 0; attempt < 10 && !opened; ++attempt) {
    opened = OpenClipboard(ClipboardOwner()) != FALSE;
    if (!opened) Sleep(20);
  }
  bool written = false;
  if (opened) {
    EmptyClipboard();
    HGLOBAL memory = GlobalAlloc(GMEM_MOVEABLE, bytes);
    if (memory != nullptr) {
      std::memcpy(GlobalLock(memory), text.data(), bytes);
      GlobalUnlock(memory);
      written = SetClipboardData(CF_UNICODETEXT, memory) != nullptr;
      if (!written) GlobalFree(memory);
    }
    if (written) {
      SetDword(RegisterClipboardFormatW(L"ExcludeClipboardContentFromMonitorProcessing"), 0);
      SetDword(RegisterClipboardFormatW(L"CanIncludeInClipboardHistory"), 0);
      SetDword(RegisterClipboardFormatW(L"CanUploadToCloudClipboard"), 0);
    }
    CloseClipboard();
  }
  SecureZeroMemory(text.data(), text.size() * sizeof(char16_t));
  if (!written) napi_throw_error(env, "FAILED", "Clipboard unavailable");
  return nullptr;
}

// The addon imports Node-API from "node.exe" (import library generated from
// node-api-headers): resolve it to the running executable, Electron.
FARPROC WINAPI LoadHostHook(unsigned int event, DelayLoadInfo* info) {
  if (event == dliNotePreLoadLibrary && _stricmp(info->szDll, "node.exe") == 0) {
    return reinterpret_cast<FARPROC>(GetModuleHandleW(nullptr));
  }
  return nullptr;
}

}  // namespace

extern "C" const PfnDliHook __pfnDliNotifyHook2 = LoadHostHook;

NAPI_MODULE_INIT(/* napi_env env, napi_value exports */) {
  napi_property_descriptor properties[] = {
      {"isAvailable", nullptr, IsAvailable, nullptr, nullptr, nullptr, napi_enumerable, nullptr},
      {"createKey", nullptr, CreateKey, nullptr, nullptr, nullptr, napi_enumerable, nullptr},
      {"useKey", nullptr, UseKeyCall, nullptr, nullptr, nullptr, napi_enumerable, nullptr},
      {"deleteKey", nullptr, DeleteKey, nullptr, nullptr, nullptr, napi_enumerable, nullptr},
      {"writeSensitiveText", nullptr, WriteSensitiveText, nullptr, nullptr, nullptr, napi_enumerable, nullptr},
  };
  napi_define_properties(env, exports, sizeof(properties) / sizeof(properties[0]), properties);
  return exports;
}
