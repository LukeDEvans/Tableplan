// The version of Liv's encryption code (messaging/crypto/ + the pinned libsodium),
// used by the integrity check (messaging/integrity.js, MESSAGING_DESIGN.md §2).
//
// Bump CRYPTO_VERSION whenever anything in messaging/crypto/ or the libsodium version
// changes, and paste the new SOURCE_HASH that test/messaging-integrity.test.js prints.
// A browser that sees the encryption code change while this number stays the same
// shows a warning, so an unannounced change to the code that guards messages is
// visible instead of silent.
export const CRYPTO_VERSION = 1;
export const SOURCE_HASH = "89b4386267f99a144abec11356a4d5e5a01d41aeffa8a4c7fd219deb913a44b4";
