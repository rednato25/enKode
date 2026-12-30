/** Engine abilities the film screens depend on. The installed engine can be older than the app. */
type Features = ReadonlySet<string>;

/** `film test auto` arrived together with queued tests on creation. */
export const supportsAutoTests = (features: Features) =>
  features.has("tests_auto") || features.has("queue_tests_on_create");

/**
 * `film encode` keeps a finished video and continues with audio and mux.
 * An older engine would encode the film again from the start.
 */
export const resumesEncodes = (features: Features) =>
  features.has("encode_resume") || features.has("copy_settings");

/** `film encode --reuse-only` fails instead of encoding over a finished video. */
export const supportsReuseOnly = (features: Features) => features.has("encode_reuse_only");

/** `film test --chunks` keeps the scenes apart and state says what they are. */
export const supportsQuickCompare = (features: Features) => features.has("quick_compare");
export const supportsTestSample = (features: Features) => features.has("test_sample");

/** `film queue addmux`. */
export const supportsQueueMux = (features: Features) => features.has("queue_mux");

/** `film cleanup --json` lists and deletes intermediates. */
export const supportsCleanup = (features: Features) => features.has("cleanup");
