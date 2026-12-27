/** Where a file sits, as its folder within `root` ("notes"), or the name of its folder
 * when it lies outside; a file at the top of the root needs no detail. */
export function fileFolder(path: string, root: string): string {
  const folder = path.replace(/[\\/][^\\/]*$/, '');
  if (root && (folder + '/').startsWith(root.replace(/[\\/]?$/, '/')))
    return folder.slice(root.replace(/[\\/]$/, '').length + 1);
  return folder.split(/[\\/]/).pop() ?? '';
}
