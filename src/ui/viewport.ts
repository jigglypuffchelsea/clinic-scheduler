import { signal } from '@preact/signals';
const q = window.matchMedia('screen and (max-width: 899px)');
export const isNarrow = signal(q.matches);
q.addEventListener('change', (e) => (isNarrow.value = e.matches));
