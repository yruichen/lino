// The sidebar's presentation: its page, whether it shows and its width, which the edge
// beside it drags to change; and whether the inspector shows, and which of its tabs.
import { changed, post, state, type SidebarPage } from './state.ts';
import { relistPapers } from './papers.ts';
import { relistHighlights } from './highlights.ts';
import { relistReview } from './review.ts';
import { focusFolderSearch } from './folder-search.ts';

/** Remembers the sidebar's width, page and visibility for new windows and the next launch. */
export function savePresentation(): void {
  post({
    kind: 'presentation',
    value: {
      width: state.sidebarWidth,
      page: state.page,
      collapsed: state.collapsed,
      inspector: state.inspector,
      inspectorTab: state.inspectorTab,
    },
  });
}
export function setPage(page: SidebarPage): void {
  if (page === 'papers') relistPapers();
  if (page === 'highlights') relistHighlights();
  if (page === 'review') relistReview();
  state.page = page;
  state.collapsed = false;
  changed();
  savePresentation();
}
/** Find in Folder: shows its page with the keyboard in its field. */
export function findInFolder(): void {
  setPage('search');
  focusFolderSearch();
}
export function toggleSidebar(): void {
  state.collapsed = !state.collapsed;
  changed();
  savePresentation();
}

// The sidebar's edge drags to resize it.
const resizer = document.getElementById('resizer')!;
resizer.addEventListener('mousedown', event => {
  event.preventDefault();
  const start = event.clientX,
    width = state.sidebarWidth;
  document.body.classList.add('resizing');
  const move = (next: MouseEvent) => {
    state.sidebarWidth = Math.round(Math.min(420, Math.max(200, width + next.clientX - start)));
    document.documentElement.style.setProperty('--sidebar-width', `${state.sidebarWidth}px`);
  };
  const up = () => {
    document.removeEventListener('mousemove', move);
    document.removeEventListener('mouseup', up);
    document.body.classList.remove('resizing');
    savePresentation();
  };
  document.addEventListener('mousemove', move);
  document.addEventListener('mouseup', up);
});
resizer.addEventListener('dblclick', () => {
  state.sidebarWidth = 264;
  document.documentElement.style.setProperty('--sidebar-width', '264px');
  savePresentation();
});
