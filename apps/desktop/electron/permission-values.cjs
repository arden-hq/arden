const ELECTRON_PERMISSION = Object.freeze({
  media: "media",
  geolocation: "geolocation",
  storageAccess: "storage-access"
});
const MEDIA_TYPE = Object.freeze({ audio: "audio", video: "video", image: "image" });

module.exports = { ELECTRON_PERMISSION, MEDIA_TYPE };
