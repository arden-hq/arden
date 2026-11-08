/**
 * @param {Pick<import("electron").Dialog, "showMessageBox">} dialog
 * @param {import("electron").BrowserWindow | null | undefined} owner
 * @param {import("electron").MessageBoxOptions} options
 */
function showMessageBox(dialog, owner, options) {
  return owner && !owner.isDestroyed()
    ? dialog.showMessageBox(owner, options)
    : dialog.showMessageBox(options);
}

module.exports = { showMessageBox };
