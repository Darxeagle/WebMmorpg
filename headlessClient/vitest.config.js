import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // integration.test.js drives a real server over real WebSocket round trips (Auth →
    // CreateCharacter → SelectCharacter, each of which can itself wait up to 8s for a reply past
    // queued NPC broadcasts) — the 5s default is too tight for that, though plain unit tests finish
    // in milliseconds regardless of this ceiling.
    testTimeout: 15000,
  },
});
