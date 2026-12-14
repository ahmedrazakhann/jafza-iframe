// No page opens after Twenty 2.0 is removed. The empty address also clears the Google Form survey that earlier builds
// registered, which Chrome keeps until it is changed.
// export const UNINSTALL_FORM =
//   'https://docs.google.com/forms/d/e/1FAIpQLSfWb8EUQ3Z0ey7nJ0ekbwuNPtBq_88M_2eZ4IxUQ8JiyyQhXA/viewform';

/** Clears the page at worker start. */
export function setUninstallPage(): void {
  void chrome.runtime.setUninstallURL('').catch(error => console.error('[uninstall] page not cleared', error));
}
