/** @type {import('next').NextConfig} */
export default {
  // `next dev` serves its dev assets only to allowed origins; without this a page opened via
  // http://127.0.0.1:3000 (not localhost) never hydrates.
  allowedDevOrigins: ["127.0.0.1"],
  // `next dev` prints the arguments of every server action, and the Secrets page passes values in them.
  logging: { serverFunctions: false },
  // No website may show the dashboard in a frame and trick the user into clicking its buttons.
  headers: async () => [
    { source: "/:path*", headers: [{ key: "Content-Security-Policy", value: "frame-ancestors 'none'" }] },
  ],
};
