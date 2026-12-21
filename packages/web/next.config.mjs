const apiBase = process.env.HARNESS_API_BASE ?? "http://127.0.0.1:4000";

/** @type {import('next').NextConfig} */
export default {
  env: { HARNESS_API_BASE: apiBase },
  // `next dev` serves its dev assets only to allowed origins; without this a page opened via
  // http://127.0.0.1:3000 (not localhost) never hydrates.
  allowedDevOrigins: ["127.0.0.1"],
};
