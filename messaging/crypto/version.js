// The version of Liv's encryption code (messaging/crypto/ + the pinned libsodium),
// used by the integrity check (messaging/integrity.js, MESSAGING_DESIGN.md §2).
//
// Bump CRYPTO_VERSION whenever anything in messaging/crypto/ or the libsodium version
// changes, and paste the new SOURCE_HASH that test/messaging-integrity.test.js prints.
// A browser that sees the encryption code change while this number stays the same
// shows a warning, so an unannounced change to the code that guards messages is
// visible instead of silent.
export const CRYPTO_VERSION = 2; // 2: attachments.js (photos in Messages)
export const SOURCE_HASH = "909c13855f7754f3ca6099bf9d854e8429408d902637c8545890add0507a0107";
