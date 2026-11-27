const URL_PROTOCOL = Object.freeze({
  http: "http:",
  https: "https:",
  about: "about:",
  file: "file:"
});
const HTTP_METHOD = Object.freeze({ get: "GET", post: "POST" });
const CONTENT_TYPE = Object.freeze({
  json: "application/json",
  form: "application/x-www-form-urlencoded",
  textPlain: "text/plain",
  octetStream: "application/octet-stream"
});

module.exports = { CONTENT_TYPE, HTTP_METHOD, URL_PROTOCOL };
