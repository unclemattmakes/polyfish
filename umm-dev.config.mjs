// @ts-check
import { defineConfig } from '@ummgames/dev'

// Settings for the shared `umm-dev` tools (node_modules/@ummgames/dev/docs). Each command reads only its own
// section.

export default defineConfig({
  // The BOTNET.TV network client is copied from megafeed, which stays private: `node tools/copy-client.mjs
  // <this folder>` from megafeed. Read at megafeed's main, from ../megafeed beside this repo's main checkout.
  // `umm-dev drift` says when the copy is stale (megafeed D106).
  runtime: { sources: { megafeed: { repo: '../megafeed', ref: 'main' } } },
})
