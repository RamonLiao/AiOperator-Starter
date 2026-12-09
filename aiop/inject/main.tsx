import { useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import Page from '../Page.tsx';
import './theme.css';

// 預覽外框切換鎖定狀態用；平台由 VendorFrame 設 hash。hash 變更不會重新載入頁面，要訂閱 hashchange。
function subscribe(cb: () => void) {
  window.addEventListener('hashchange', cb);
  return () => window.removeEventListener('hashchange', cb);
}
const getLocked = () => location.hash === '#locked';

function Root() {
  const locked = useSyncExternalStore(subscribe, getLocked, () => false);
  return <Page locked={locked} onBalance={() => {}} />;
}

createRoot(document.getElementById('root')!).render(<Root />);
