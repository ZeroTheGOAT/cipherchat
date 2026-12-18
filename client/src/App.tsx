import { Navigate, Route, Routes } from 'react-router-dom';
import { Center } from '@astryxdesign/core/Center';
import { Spinner } from '@astryxdesign/core/Spinner';
import { useAppState } from './state/app.tsx';
import { AuthPage } from './pages/AuthPage.tsx';
import { InvitePage } from './pages/InvitePage.tsx';
import { HomePage } from './pages/HomePage.tsx';
import { MissingKeysPage } from './pages/MissingKeysPage.tsx';
import { CallOverlay } from './components/CallOverlay.tsx';
import { RecoveryKeysDialog } from './components/RecoveryKeysDialog.tsx';
import { controller } from './state/app.tsx';

export function App() {
  const state = useAppState();

  if (state.phase === 'booting') {
    return (
      <Center height="100dvh">
        <Spinner label="Loading CipherChat…" size="lg" />
      </Center>
    );
  }

  if (state.phase === 'unauthenticated') {
    return (
      <Routes>
        <Route path="/login" element={<AuthPage mode="login" />} />
        <Route path="/signup" element={<AuthPage mode="signup" />} />
        <Route path="/invite/:token" element={<InvitePage />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    );
  }

  if (state.missingKeys) {
    return (
      <Routes>
        <Route path="*" element={<MissingKeysPage />} />
      </Routes>
    );
  }

  return (
    <>
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/chat/:chatId" element={<HomePage />} />
        <Route path="/group/:groupId" element={<HomePage />} />
        <Route path="/invite/:token" element={<InvitePage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      <CallOverlay />
      {state.pendingRecoveryKeys && state.user && (
        <RecoveryKeysDialog
          isOpen
          username={state.user.username}
          keys={state.pendingRecoveryKeys}
          onClose={() => controller.dismissRecoveryKeys()}
        />
      )}
    </>
  );
}
