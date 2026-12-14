// What the sidebar asks of the PDF pane. The pane fills these in as it loads, so the
// sidebar reaches it without loading PDF.js itself.
export const previewActions = {
  compile(): void {},
  toggle(): void {},
  hidden: (): boolean => true,
  showLog(): void {},
};
