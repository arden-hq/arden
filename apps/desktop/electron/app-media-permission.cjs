/**
 * @param {{
 *   permission: string,
 *   mediaTypes: readonly string[] | undefined,
 *   requestingUrl: string,
 *   fromMainWindow: boolean,
 *   isAppDocument: (url: string) => boolean
 * }} request
 * @returns {boolean}
 */
function allowsAppMicrophone({
  permission,
  mediaTypes,
  requestingUrl,
  fromMainWindow,
  isAppDocument
}) {
  if (permission !== "media" || !fromMainWindow) return false;
  if (mediaTypes === undefined || mediaTypes.length === 0) return false;
  return mediaTypes.every((type) => type === "audio") && isAppDocument(requestingUrl);
}

module.exports = { allowsAppMicrophone };
