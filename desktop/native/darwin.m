// macOS part of the desktop key store, loaded by desktop/src/main.ts. Same
// scheme as the iOS app (ios/App/App/NativeVaultPlugin.swift): the key
// encryption key is 32 random bytes in a data protection Keychain item with
// the `.userPresence` access control (Touch ID or the account password) and
// `WhenPasscodeSetThisDeviceOnly`: never synced, never in backups. The app
// must be signed with a keychain-access-groups entitlement (docs/desktop.md).
//
// Built by scripts/desktop.mjs with clang against Node-API only (no node-gyp).

// memset_s, which the compiler may not optimize away.
#define __STDC_WANT_LIB_EXT1__ 1
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#import <AppKit/AppKit.h>
#import <Foundation/Foundation.h>
#import <LocalAuthentication/LocalAuthentication.h>
#import <Security/Security.h>
#include <node_api.h>

static NSString *const kService = @"fr.gouv.anct.suite.totp.vault-kek";
static NSString *const kAccount = @"v1";
enum { kKeyBytes = 32, kMaxReasonBytes = 512 };

typedef enum { OP_AVAILABLE, OP_CREATE, OP_USE, OP_DELETE } Operation;

typedef struct {
  napi_async_work work;
  napi_deferred deferred;
  Operation op;
  char reason[kMaxReasonBytes];
  // Results, set on the worker thread.
  const char *code;  // NULL on success
  char message[128];
  bool available;
  uint8_t key[kKeyBytes];
} Job;

static void fail(Job *job, const char *code, const char *message, OSStatus status) {
  job->code = code;
  if (status != errSecSuccess) {
    snprintf(job->message, sizeof job->message, "%s (%d)", message, (int)status);
  } else {
    snprintf(job->message, sizeof job->message, "%s", message);
  }
}

static NSDictionary *itemQuery(void) {
  return @{
    (__bridge id)kSecClass : (__bridge id)kSecClassGenericPassword,
    (__bridge id)kSecAttrService : kService,
    (__bridge id)kSecAttrAccount : kAccount,
    (__bridge id)kSecUseDataProtectionKeychain : @YES,
  };
}

static bool deviceSecure(void) {
  NSError *error = nil;
  return [[LAContext new] canEvaluatePolicy:LAPolicyDeviceOwnerAuthentication error:&error];
}

static void createKey(Job *job) {
  SecItemDelete((__bridge CFDictionaryRef)itemQuery());
  if (!deviceSecure()) {
    fail(job, "NOT_SECURE", "No account password or Touch ID", errSecSuccess);
    return;
  }
  CFErrorRef accessError = NULL;
  SecAccessControlRef access = SecAccessControlCreateWithFlags(
      kCFAllocatorDefault, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly, kSecAccessControlUserPresence,
      &accessError);
  if (access == NULL) {
    if (accessError != NULL) CFRelease(accessError);
    fail(job, "FAILED", "Access control creation failed", errSecSuccess);
    return;
  }
  uint8_t bytes[kKeyBytes];
  OSStatus status = SecRandomCopyBytes(kSecRandomDefault, kKeyBytes, bytes);
  if (status != errSecSuccess) {
    CFRelease(access);
    fail(job, "FAILED", "Random generation failed", status);
    return;
  }
  NSMutableDictionary *query = [itemQuery() mutableCopy];
  query[(__bridge id)kSecAttrSynchronizable] = @NO;
  query[(__bridge id)kSecAttrAccessControl] = (__bridge id)access;
  query[(__bridge id)kSecValueData] = [NSData dataWithBytes:bytes length:kKeyBytes];
  memset_s(bytes, sizeof bytes, 0, sizeof bytes);
  status = SecItemAdd((__bridge CFDictionaryRef)query, NULL);
  CFRelease(access);
  if (status == errSecMissingEntitlement) {
    fail(job, "FAILED", "Missing keychain entitlement: the app is not signed for it", status);
  } else if (status != errSecSuccess) {
    fail(job, "FAILED", "Keychain error", status);
  }
}

// Shows the Touch ID / password prompt, then copies the key into the job.
static void useKey(Job *job) {
  LAContext *context = [LAContext new];
  context.localizedReason = [NSString stringWithUTF8String:job->reason] ?: @"";
  NSMutableDictionary *query = [itemQuery() mutableCopy];
  query[(__bridge id)kSecReturnData] = @YES;
  query[(__bridge id)kSecMatchLimit] = (__bridge id)kSecMatchLimitOne;
  query[(__bridge id)kSecUseAuthenticationContext] = context;
  CFTypeRef item = NULL;
  OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)query, &item);
  switch (status) {
    case errSecSuccess: {
      NSData *data = CFBridgingRelease(item);
      if (![data isKindOfClass:[NSData class]] || data.length != kKeyBytes) {
        fail(job, "FAILED", "Invalid key", errSecSuccess);
        return;
      }
      memcpy(job->key, data.bytes, kKeyBytes);
      return;
    }
    case errSecUserCanceled:
    case errSecAuthFailed:
      fail(job, "CANCELLED", "Cancelled", status);
      return;
    case errSecItemNotFound:
      // Removing the account password deletes the item.
      fail(job, "KEY_INVALIDATED", "Key not found", status);
      return;
    default:
      if (item != NULL) CFRelease(item);
      fail(job, "FAILED", "Keychain error", status);
  }
}

static void execute(napi_env env, void *data) {
  (void)env;
  Job *job = data;
  @autoreleasepool {
    switch (job->op) {
      case OP_AVAILABLE:
        job->available = deviceSecure();
        break;
      case OP_CREATE:
        createKey(job);
        break;
      case OP_USE:
        useKey(job);
        break;
      case OP_DELETE: {
        OSStatus status = SecItemDelete((__bridge CFDictionaryRef)itemQuery());
        if (status != errSecSuccess && status != errSecItemNotFound) fail(job, "FAILED", "Keychain error", status);
        break;
      }
    }
  }
}

static void complete(napi_env env, napi_status status, void *data) {
  Job *job = data;
  napi_value result = NULL;
  if (status != napi_ok) {
    fail(job, "FAILED", "Operation not run", errSecSuccess);
  }
  if (job->code != NULL) {
    napi_value code, message;
    napi_create_string_utf8(env, job->code, NAPI_AUTO_LENGTH, &code);
    napi_create_string_utf8(env, job->message, NAPI_AUTO_LENGTH, &message);
    napi_create_error(env, code, message, &result);
    napi_reject_deferred(env, job->deferred, result);
  } else {
    switch (job->op) {
      case OP_AVAILABLE:
        napi_get_boolean(env, job->available, &result);
        break;
      case OP_USE:
        napi_create_buffer_copy(env, kKeyBytes, job->key, NULL, &result);
        break;
      default:
        napi_get_undefined(env, &result);
    }
    napi_resolve_deferred(env, job->deferred, result);
  }
  memset_s(job->key, sizeof job->key, 0, sizeof job->key);
  napi_delete_async_work(env, job->work);
  free(job);
}

static napi_value start(napi_env env, Job *job) {
  napi_value promise, name;
  napi_create_promise(env, &job->deferred, &promise);
  napi_create_string_utf8(env, "lst_native", NAPI_AUTO_LENGTH, &name);
  napi_create_async_work(env, NULL, name, execute, complete, job, &job->work);
  napi_queue_async_work(env, job->work);
  return promise;
}

static Job *newJob(Operation op) {
  Job *job = calloc(1, sizeof(Job));
  job->op = op;
  return job;
}

static napi_value IsAvailable(napi_env env, napi_callback_info info) {
  (void)info;
  return start(env, newJob(OP_AVAILABLE));
}

static napi_value CreateKey(napi_env env, napi_callback_info info) {
  (void)info;
  return start(env, newJob(OP_CREATE));
}

static napi_value DeleteKey(napi_env env, napi_callback_info info) {
  (void)info;
  return start(env, newJob(OP_DELETE));
}

// useKey(reason: string, challenge: Buffer): the challenge is only used on Windows.
static napi_value UseKey(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  Job *job = newJob(OP_USE);
  size_t length = 0;
  if (argc < 1 || napi_get_value_string_utf8(env, argv[0], job->reason, sizeof job->reason, &length) != napi_ok) {
    free(job);
    napi_throw_type_error(env, "FAILED", "reason must be a string");
    return NULL;
  }
  return start(env, job);
}

// Concealed: clipboard managers that follow the nspasteboard.org convention
// do not record it.
static napi_value WriteSensitiveText(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  size_t length = 0;
  if (argc < 1 || napi_get_value_string_utf8(env, argv[0], NULL, 0, &length) != napi_ok || length > 1024) {
    napi_throw_type_error(env, "FAILED", "text must be a short string");
    return NULL;
  }
  char buffer[1025];
  napi_get_value_string_utf8(env, argv[0], buffer, sizeof buffer, &length);
  @autoreleasepool {
    NSString *text = [[NSString alloc] initWithBytes:buffer length:length encoding:NSUTF8StringEncoding];
    memset_s(buffer, sizeof buffer, 0, sizeof buffer);
    NSPasteboard *pasteboard = [NSPasteboard generalPasteboard];
    NSString *concealed = @"org.nspasteboard.ConcealedType";
    [pasteboard declareTypes:@[ NSPasteboardTypeString, concealed ] owner:nil];
    [pasteboard setString:text ?: @"" forType:NSPasteboardTypeString];
    [pasteboard setData:[NSData data] forType:concealed];
  }
  return NULL;
}

NAPI_MODULE_INIT(/* napi_env env, napi_value exports */) {
  napi_property_descriptor properties[] = {
      {"isAvailable", NULL, IsAvailable, NULL, NULL, NULL, napi_enumerable, NULL},
      {"createKey", NULL, CreateKey, NULL, NULL, NULL, napi_enumerable, NULL},
      {"useKey", NULL, UseKey, NULL, NULL, NULL, napi_enumerable, NULL},
      {"deleteKey", NULL, DeleteKey, NULL, NULL, NULL, napi_enumerable, NULL},
      {"writeSensitiveText", NULL, WriteSensitiveText, NULL, NULL, NULL, napi_enumerable, NULL},
  };
  napi_define_properties(env, exports, sizeof properties / sizeof properties[0], properties);
  return exports;
}
