module.exports = {
  reactStrictMode: true,
  env: {
    LIFF_ID: process.env.LIFF_ID,
    DEV_MODE: process.env.DEV_MODE,
    // Public: shown on the "Add on LINE" button. LINE_MESSAGING_TOKEN must never be listed here (it would ship to the browser).
    LINE_OA_BASIC_ID: process.env.LINE_OA_BASIC_ID,
  },
};
