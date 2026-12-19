import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Avatar } from '@astryxdesign/core/Avatar';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Divider } from '@astryxdesign/core/Divider';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Switch } from '@astryxdesign/core/Switch';
import { Tab, TabList } from '@astryxdesign/core/TabList';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import type { DeviceSession, WebAuthnCredentialInfo } from '@relayview/shared/types';
import { useAppState, controller } from '../state/app.tsx';
import { api } from '../lib/api.ts';
import { enrollBiometricCredential, isBiometricAvailable } from '../lib/webauthn.ts';
import { RecoveryKeysDialog } from './RecoveryKeysDialog.tsx';
import {
  APP_THEME_PRESETS,
  getAppTheme,
  subscribeAppTheme,
  updateAppTheme,
  type ColorMode,
} from '../lib/appTheme.ts';
const OPEN_HIDDEN_CHATS_EVENT = 'cc:open-hidden-chats';
import { FingerprintIcon, KeyIcon, ShieldIcon } from './Icons.tsx';

const USERNAME_RE = /^[a-z0-9_]{3,20}$/;

type SettingsTab = 'profile' | 'appearance' | 'privacy' | 'security' | 'blocked' | 'devices' | 'notifications';

function errorMessage(error: string | undefined, fallback: string): string {
  switch (error) {
    case 'username_taken':
      return 'That username is taken.';
    case 'invalid_username':
      return 'Use 3–20 lowercase letters, numbers, or underscores.';
    case 'wrong_password':
      return 'Incorrect password.';
    case 'password_too_short':
      return 'Password must be at least 8 characters.';
    case 'different_account':
      return 'This backup belongs to a different account.';
    case 'invalid_key_or_file':
      return 'Wrong recovery key or corrupted backup file.';
    case 'user_not_found':
      return 'User not found.';
    case 'cannot_block_self':
      return 'You cannot block yourself.';
    default:
      return fallback;
  }
}

function AppearanceSettings() {
  const settings = useSyncExternalStore(subscribeAppTheme, getAppTheme, getAppTheme);
  const modes: { id: ColorMode; label: string }[] = [
    { id: 'system', label: 'System' },
    { id: 'light', label: 'Light' },
    { id: 'dark', label: 'Dark' },
  ];
  return (
    <VStack gap={4} width="100%" hAlign="start">
      <VStack gap={1} hAlign="start">
        <Heading level={3}>Appearance</Heading>
        <Text type="supporting" size="sm">
          Pick a color theme for the whole app, including the inbox sidebar. Changes apply instantly and are saved on this device.
        </Text>
      </VStack>

      <VStack gap={2} hAlign="start" width="100%">
        <Text size="sm" weight="medium">Mode</Text>
        <div className="cc-mode-group" role="radiogroup" aria-label="Light or dark mode">
          {modes.map((m) => (
            <button
              key={m.id}
              type="button"
              role="radio"
              aria-checked={settings.mode === m.id}
              onClick={() => updateAppTheme({ mode: m.id })}
            >
              {m.label}
            </button>
          ))}
        </div>
      </VStack>

      <VStack gap={2} hAlign="start" width="100%">
        <Text size="sm" weight="medium">App theme</Text>
        <div className="cc-theme-grid" role="radiogroup" aria-label="App theme">
          {APP_THEME_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              role="radio"
              aria-checked={settings.preset === preset.id}
              aria-label={preset.name}
              className="cc-theme-option"
              onClick={() => updateAppTheme({ preset: preset.id })}
            >
              <span className="cc-theme-dots" aria-hidden="true">
                {preset.dots.map((c, i) => (
                  <span key={i} style={{ background: c }} />
                ))}
              </span>
              <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', textAlign: 'left', minWidth: 0 }}>
                <span style={{ fontSize: '0.9rem', fontWeight: 600 }}>{preset.name}</span>
                <span style={{ fontSize: '0.74rem', color: 'var(--color-text-secondary)' }}>{preset.description}</span>
              </span>
            </button>
          ))}
        </div>
      </VStack>

      <VStack gap={2} hAlign="start" width="100%">
        <Text size="sm" weight="medium">Custom color</Text>
        <HStack
          gap={3}
          align="center"
          width="100%"
          style={{
            padding: '10px 12px',
            borderRadius: '14px',
            border: settings.preset === 'custom' ? '1px solid var(--cc-selected-bar)' : '1px solid var(--color-border)',
            background: settings.preset === 'custom' ? 'var(--cc-selected-bg)' : 'var(--color-background-surface)',
          }}
        >
          <input
            type="color"
            className="cc-color-input"
            aria-label="Custom accent color"
            value={settings.customColor}
            onChange={(e) => updateAppTheme({ preset: 'custom', customColor: e.target.value.toLowerCase() })}
          />
          <VStack gap={0} hAlign="start" style={{ flex: 1, minWidth: 0 }}>
            <Text size="sm" weight="medium">
              {settings.preset === 'custom' ? 'Custom color in use' : 'Choose any color'}
            </Text>
            <Text type="supporting" size="sm">
              Sidebar, highlights, bubbles and buttons are matched to it automatically.
            </Text>
          </VStack>
          <Text type="supporting" size="sm">{settings.customColor.toUpperCase()}</Text>
        </HStack>
      </VStack>
    </VStack>
  );
}

export function ProfileDialog({
  isOpen,
  onClose,
  initialTab = 'profile',
}: {
  isOpen: boolean;
  onClose: () => void;
  initialTab?: 'profile' | 'appearance';
}) {
  const state = useAppState();
  const showToast = useToast();
  const backupFileRef = useRef<HTMLInputElement | null>(null);
  const [tab, setTab] = useState<SettingsTab>('profile');

  // Privacy busy
  const [privacyBusy, setPrivacyBusy] = useState(false);

  // Username editing
  const [editingUsername, setEditingUsername] = useState(false);
  const [usernameDraft, setUsernameDraft] = useState('');
  const [usernameBusy, setUsernameBusy] = useState(false);
  const [usernameError, setUsernameError] = useState<string | null>(null);

  // Password change
  const [editingPassword, setEditingPassword] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  // Encrypted backup
  const [exportedKey, setExportedKey] = useState<string | null>(null);
  const [backupBusy, setBackupBusy] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreFileText, setRestoreFileText] = useState<string | null>(null);
  const [restoreFileName, setRestoreFileName] = useState<string | null>(null);
  const [restoreKey, setRestoreKey] = useState('');
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);

  // Account deletion
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Security Dashboard: Recovery keys regeneration + Biometrics
  const [regenOpen, setRegenOpen] = useState(false);
  const [regenPassword, setRegenPassword] = useState('');
  const [regenBusy, setRegenBusy] = useState(false);
  const [regenError, setRegenError] = useState<string | null>(null);
  const [freshRecoveryKeys, setFreshRecoveryKeys] = useState<string[] | null>(null);

  const [bioAvailable, setBioAvailable] = useState(false);
  const [bioCreds, setBioCreds] = useState<WebAuthnCredentialInfo[]>([]);
  const [bioLabel, setBioLabel] = useState('');
  const [bioBusy, setBioBusy] = useState(false);
  const [bioError, setBioError] = useState<string | null>(null);

  // Blocked contacts
  const [blockUsername, setBlockUsername] = useState('');
  const [blockBusy, setBlockBusy] = useState(false);
  const [blockError, setBlockError] = useState<string | null>(null);

  // Devices / Sessions
  const [sessions, setSessions] = useState<DeviceSession[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setTab(initialTab);
    setEditingUsername(false);
    setUsernameDraft('');
    setUsernameError(null);
    setEditingPassword(false);
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setPasswordError(null);
    setExportedKey(null);
    setRestoring(false);
    setRestoreFileText(null);
    setRestoreFileName(null);
    setRestoreKey('');
    setRestoreError(null);
    setConfirmingDelete(false);
    setDeletePassword('');
    setDeleteError(null);
    setRegenOpen(false);
    setRegenPassword('');
    setRegenError(null);
    setBioError(null);
    setBlockError(null);
    void isBiometricAvailable().then(setBioAvailable);
    void controller.refreshBlocked();
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    if (tab === 'security') {
      void api.webauthnListCredentials().then((res) => {
        if (res.ok) setBioCreds(res.data.credentials);
      });
    } else if (tab === 'devices') {
      setSessionsLoading(true);
      void api.listSessions().then((res) => {
        setSessionsLoading(false);
        if (res.ok) setSessions(res.data.sessions);
      });
    } else if (tab === 'blocked') {
      void controller.refreshBlocked();
    }
  }, [isOpen, tab]);

  const user = state.user;
  if (!user) return null;

  const lanIp = state.networkInfo?.lanIps[0] ?? null;
  const currentPort = window.location.port ? `:${window.location.port}` : '';
  const lanUrl = lanIp ? `${window.location.protocol}//${lanIp}${currentPort}` : null;

  async function saveUsername() {
    const clean = usernameDraft.trim().toLowerCase();
    if (!USERNAME_RE.test(clean)) {
      setUsernameError('Use 3–20 lowercase letters, numbers, or underscores.');
      return;
    }
    setUsernameBusy(true);
    setUsernameError(null);
    const res = await controller.changeUsername(clean);
    setUsernameBusy(false);
    if (!res.ok) {
      setUsernameError(errorMessage(res.error, 'Could not change username.'));
      return;
    }
    setEditingUsername(false);
    showToast({ body: 'Username updated' });
  }

  async function savePassword() {
    if (newPassword.length < 8) {
      setPasswordError('Password must be at least 8 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('New passwords do not match.');
      return;
    }
    setPasswordBusy(true);
    setPasswordError(null);
    const res = await controller.changePassword(currentPassword, newPassword);
    setPasswordBusy(false);
    if (!res.ok) {
      setPasswordError(errorMessage(res.error, 'Could not change password.'));
      return;
    }
    setEditingPassword(false);
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    showToast({ body: 'Password updated' });
  }

  async function handleExportBackup() {
    setBackupBusy(true);
    const res = await controller.exportEncryptedBackup();
    setBackupBusy(false);
    if (!res) {
      showToast({ body: 'Backup failed' });
      return;
    }
    const blob = new Blob([JSON.stringify(res.backup, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cypherchat-backup-${user?.username ?? 'account'}.ccbackup.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setExportedKey(res.recoveryKey);
    showToast({ body: 'Encrypted backup downloaded' });
  }

  async function handleRestoreBackup() {
    if (!restoreFileText || !restoreKey.trim()) return;
    setRestoreBusy(true);
    setRestoreError(null);
    const res = await controller.restoreEncryptedBackup(restoreFileText, restoreKey.trim());
    setRestoreBusy(false);
    if (!res.ok) {
      setRestoreError(errorMessage(res.error, 'Could not restore backup.'));
      return;
    }
    setRestoring(false);
    setRestoreFileText(null);
    setRestoreFileName(null);
    setRestoreKey('');
    showToast({ body: `Restored ${res.messagesRestored ?? 0} messages` });
  }

  async function handleDeleteAccount() {
    setDeleteBusy(true);
    setDeleteError(null);
    const res = await controller.deleteAccount(deletePassword);
    setDeleteBusy(false);
    if (!res.ok) {
      setDeleteError(errorMessage(res.error, 'Could not delete account.'));
      return;
    }
    onClose();
  }

  async function handlePrivacyChange(patch: {
    stealthMode?: boolean;
    readReceiptsEnabled?: boolean;
    autoBlurImages?: boolean;
  }) {
    setPrivacyBusy(true);
    const res = await controller.updatePrivacy(patch);
    setPrivacyBusy(false);
    if (!res.ok) showToast({ body: 'Could not update setting' });
  }

  async function handleRegenerateKeys() {
    if (!regenPassword) return;
    setRegenBusy(true);
    setRegenError(null);
    const res = await controller.regenerateRecoveryKeys(regenPassword);
    setRegenBusy(false);
    if (!res.ok || !res.recoveryKeys) {
      setRegenError(errorMessage(res.error, 'Could not regenerate keys.'));
      return;
    }
    setRegenOpen(false);
    setRegenPassword('');
    setFreshRecoveryKeys(res.recoveryKeys);
  }

  async function handleEnrollBiometrics() {
    setBioBusy(true);
    setBioError(null);
    const res = await enrollBiometricCredential(bioLabel.trim() || 'Biometric Device');
    setBioBusy(false);
    if (!res.ok) {
      setBioError(
        res.error === 'cancelled'
          ? 'Enrollment was cancelled.'
          : res.error === 'biometrics_unavailable'
            ? 'Biometric authenticator is not available on this device/origin.'
            : 'Could not enroll biometric login.',
      );
      return;
    }
    setBioLabel('');
    setBioCreds((prev) => [res.credential, ...prev]);
    showToast({ body: 'Biometric device enrolled' });
  }

  async function handleRemoveBiometric(id: string) {
    const res = await api.webauthnDeleteCredential(id);
    if (res.ok) {
      setBioCreds((prev) => prev.filter((c) => c.id !== id));
      showToast({ body: 'Biometric device removed' });
    }
  }

  async function handleBlockUser() {
    const clean = blockUsername.trim().toLowerCase();
    if (!clean) return;
    setBlockBusy(true);
    setBlockError(null);
    const res = await controller.blockUser({ username: clean });
    setBlockBusy(false);
    if (!res.ok) {
      setBlockError(errorMessage(res.error, 'Could not block user.'));
      return;
    }
    setBlockUsername('');
    showToast({ body: `Blocked @${clean}` });
  }

  async function handleUnblockUser(userId: string, username: string) {
    const res = await controller.unblockUser(userId);
    if (res.ok) showToast({ body: `Unblocked @${username}` });
  }

  async function handleRevokeSession(sessionId: string) {
    const res = await api.revokeSession(sessionId);
    if (res.ok) {
      setSessions((prev) => prev.filter((s) => s.id !== sessionId));
      showToast({ body: 'Device signed out' });
    }
  }

  async function handleRevokeOthers() {
    const res = await api.revokeOtherSessions();
    if (res.ok) {
      setSessions((prev) => prev.filter((s) => s.current));
      showToast({ body: `Signed out ${res.data.revoked} other device(s)` });
    }
  }

  async function toggleDesktopNotifications(enabled: boolean) {
    if (enabled && typeof Notification !== 'undefined' && Notification.permission === 'default') {
      const perm = await Notification.requestPermission().catch(() => 'denied');
      if (perm !== 'granted') {
        showToast({ body: 'Browser denied notification permission' });
        controller.updateNotifications({ desktopEnabled: false });
        return;
      }
    }
    controller.updateNotifications({ desktopEnabled: enabled });
  }

  return (
    <>
      <Dialog isOpen={isOpen} onOpenChange={(open) => (open ? null : onClose())} width={640} maxHeight="88dvh">
        <VStack gap={3} width="100%">
          <DialogHeader title="Profile & Settings" />

          <TabList value={tab} onChange={(v) => setTab(v as SettingsTab)} layout="fill" hasDivider>
            <Tab value="profile" label="Profile" />
            <Tab value="appearance" label="Appearance" />
            <Tab value="privacy" label="Privacy" />
            <Tab value="security" label="Security" />
            <Tab value="blocked" label="Blocked" />
            <Tab value="devices" label="Devices" />
            <Tab value="notifications" label="Alerts" />
          </TabList>

          {/* PROFILE TAB */}
          {tab === 'profile' && (
            <VStack gap={4} width="100%">
              <HStack gap={3} align="center" justify="between" width="100%">
                <HStack gap={3} align="center">
                  <Avatar name={user.username} size="lg" />
                  <VStack gap={0} hAlign="start">
                    <Heading level={3}>@{user.username}</Heading>
                    <Text type="supporting" size="sm">
                      Member since {new Date(user.createdAt).toLocaleDateString()}
                    </Text>
                  </VStack>
                </HStack>
                {!editingUsername && (
                  <Button
                    variant="ghost"
                    size="sm"
                    label="Edit username"
                    onClick={() => {
                      setUsernameDraft(user.username);
                      setEditingUsername(true);
                    }}
                  />
                )}
              </HStack>

              {editingUsername && (
                <VStack gap={2} width="100%">
                  {usernameError && <Banner status="error" title={usernameError} />}
                  <TextInput label="New username" value={usernameDraft} onChange={setUsernameDraft} />
                  <HStack gap={2} justify="end" width="100%">
                    <Button variant="ghost" size="sm" label="Cancel" onClick={() => setEditingUsername(false)} />
                    <Button variant="primary" size="sm" label="Save" isLoading={usernameBusy} onClick={() => void saveUsername()} />
                  </HStack>
                </VStack>
              )}

              <Divider />

              {/* Password */}
              <VStack gap={2} width="100%" hAlign="start">
                <HStack justify="between" align="center" width="100%">
                  <Text style={{ fontWeight: 600 }}>Password</Text>
                  {!editingPassword && (
                    <Button variant="ghost" size="sm" label="Change password" onClick={() => setEditingPassword(true)} />
                  )}
                </HStack>
                {editingPassword && (
                  <VStack gap={2} width="100%">
                    {passwordError && <Banner status="error" title={passwordError} />}
                    <TextInput label="Current password" type="password" value={currentPassword} onChange={setCurrentPassword} />
                    <TextInput label="New password" type="password" value={newPassword} onChange={setNewPassword} />
                    <TextInput label="Confirm new password" type="password" value={confirmPassword} onChange={setConfirmPassword} />
                    <HStack gap={2} justify="end" width="100%">
                      <Button variant="ghost" size="sm" label="Cancel" onClick={() => setEditingPassword(false)} />
                      <Button variant="primary" size="sm" label="Update password" isLoading={passwordBusy} onClick={() => void savePassword()} />
                    </HStack>
                  </VStack>
                )}
              </VStack>

              <Divider />

              {/* Encrypted Backup */}
              <VStack gap={2} width="100%" hAlign="start">
                <Text style={{ fontWeight: 600 }}>Encrypted Backup</Text>
                <Text type="supporting" size="sm">
                  Export or restore your local encrypted chat history.
                </Text>
                <HStack gap={2}>
                  <Button variant="secondary" size="sm" label="Export backup" isLoading={backupBusy} onClick={() => void handleExportBackup()} />
                  <Button variant="ghost" size="sm" label={restoring ? 'Cancel restore' : 'Restore backup'} onClick={() => setRestoring((r) => !r)} />
                </HStack>
                {exportedKey && (
                  <Banner status="info" title="Backup recovery key (save this)" description={exportedKey} />
                )}
                {restoring && (
                  <VStack gap={2} width="100%">
                    {restoreError && <Banner status="error" title={restoreError} />}
                    <input
                      ref={backupFileRef}
                      type="file"
                      accept=".json"
                      style={{ display: 'none' }}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (!f) return;
                        setRestoreFileName(f.name);
                        void f.text().then(setRestoreFileText);
                      }}
                    />
                    <Button variant="secondary" size="sm" label={restoreFileName ?? 'Choose backup file'} onClick={() => backupFileRef.current?.click()} />
                    <TextInput label="Backup recovery key" value={restoreKey} onChange={setRestoreKey} />
                    <Button variant="primary" size="sm" label="Restore" isLoading={restoreBusy} isDisabled={!restoreFileText || !restoreKey.trim()} onClick={() => void handleRestoreBackup()} />
                  </VStack>
                )}
              </VStack>

              {lanUrl && (
                <>
                  <Divider />
                  <VStack gap={1} width="100%" hAlign="start">
                    <Text size="sm" style={{ fontWeight: 600 }}>Local network address</Text>
                    <Text type="supporting" size="sm">{lanUrl}</Text>
                  </VStack>
                </>
              )}

              <Divider />

              <HStack justify="between" width="100%">
                <Button variant="secondary" size="sm" label="Sign out" onClick={() => { onClose(); void controller.logout(); }} />
                <Button variant="ghost" size="sm" label="Delete account" onClick={() => setConfirmingDelete((c) => !c)} />
              </HStack>

              {confirmingDelete && (
                <VStack gap={2} width="100%">
                  {deleteError && <Banner status="error" title={deleteError} />}
                  <Banner status="warning" title="This permanently deletes your account and server data." />
                  <TextInput label="Confirm password" type="password" value={deletePassword} onChange={setDeletePassword} />
                  <HStack gap={2} justify="end" width="100%">
                    <Button variant="ghost" size="sm" label="Cancel" onClick={() => setConfirmingDelete(false)} />
                    <Button variant="primary" size="sm" label="Permanently delete" isLoading={deleteBusy} onClick={() => void handleDeleteAccount()} />
                  </HStack>
                </VStack>
              )}
            </VStack>
          )}

          {/* APPEARANCE TAB */}
          {tab === 'appearance' && <AppearanceSettings />}

          {/* PRIVACY SETTINGS TAB */}
          {tab === 'privacy' && (
            <VStack gap={4} width="100%" hAlign="start">
              <Heading level={3}>Privacy Settings</Heading>
              <Switch
                label="Hide online status (Stealth mode)"
                description="Appear offline and hide your last-seen and typing indicators."
                value={user.stealthMode}
                isLoading={privacyBusy}
                isDisabled={privacyBusy}
                onChange={(v) => void handlePrivacyChange({ stealthMode: v })}
              />
              <Divider />
              <Switch
                label="Read receipts"
                description="Let contacts see when you have read their messages."
                value={user.readReceiptsEnabled}
                isLoading={privacyBusy}
                isDisabled={privacyBusy}
                onChange={(v) => void handlePrivacyChange({ readReceiptsEnabled: v })}
              />
              <Divider />
              <Switch
                label="Automatic image blurring & sensitive-content warnings"
                description="Blur incoming images behind a tap-to-reveal overlay by default."
                value={user.autoBlurImages}
                isLoading={privacyBusy}
                isDisabled={privacyBusy}
                onChange={(v) => void handlePrivacyChange({ autoBlurImages: v })}
              />
              <Divider />
              <HStack gap={3} align="center" justify="between" width="100%">
                <VStack gap={0} hAlign="start" style={{ flex: 1, minWidth: 0 }}>
                  <Text size="sm">Hidden chats</Text>
                  <Text type="supporting" size="sm">
                    {state.hiddenChats.length > 0
                      ? `${state.hiddenChats.length} hidden. You can also type #hidden in the chat search.`
                      : 'View chats you hid. You can also type #hidden in the chat search.'}
                  </Text>
                </VStack>
                <Button
                  variant="secondary"
                  size="sm"
                  label="Open hidden chats"
                  onClick={() => {
                    onClose();
                    window.dispatchEvent(new Event(OPEN_HIDDEN_CHATS_EVENT));
                  }}
                />
              </HStack>
            </VStack>
          )}

          {/* SECURITY DASHBOARD TAB */}
          {tab === 'security' && (
            <VStack gap={4} width="100%" hAlign="start">
              <HStack gap={2} align="center">
                <ShieldIcon />
                <Heading level={3}>Security Dashboard</Heading>
              </HStack>

              <VStack
                gap={1}
                padding={3}
                width="100%"
                hAlign="start"
                style={{
                  border: '1px solid var(--color-border)',
                  borderRadius: '8px',
                }}
              >
                <Text size="sm" style={{ fontWeight: 600 }}>End-to-End Encryption Active</Text>
                <Text type="supporting" size="sm">
                  P-256 ECDH / ECDSA + HKDF-SHA-256 + AES-GCM-256. Private keys are stored non-extractably in this browser&apos;s IndexedDB.
                </Text>
                {state.ownFingerprint && (
                  <Text
                    size="sm"
                    style={{
                      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                      marginTop: '4px',
                      wordBreak: 'break-all',
                    }}
                  >
                    Key fingerprint: {state.ownFingerprint.slice(0, 32).toUpperCase()}
                  </Text>
                )}
              </VStack>

              <Divider />

              {/* Recovery / Security Keys */}
              <VStack gap={2} width="100%" hAlign="start">
                <HStack justify="between" align="center" width="100%">
                  <HStack gap={2} align="center">
                    <KeyIcon width={16} height={16} />
                    <Text style={{ fontWeight: 600 }}>Account Security Keys</Text>
                  </HStack>
                  <Text type="supporting" size="sm">
                    {user.recoveryKeysRemaining} unused remaining
                  </Text>
                </HStack>
                <Text type="supporting" size="sm">
                  Security keys are the only way to recover your account if you forget your password.
                </Text>
                {!regenOpen ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    label="Regenerate security keys"
                    onClick={() => setRegenOpen(true)}
                  />
                ) : (
                  <VStack gap={2} width="100%">
                    {regenError && <Banner status="error" title={regenError} />}
                    <TextInput
                      label="Confirm current password"
                      type="password"
                      value={regenPassword}
                      onChange={setRegenPassword}
                    />
                    <HStack gap={2}>
                      <Button variant="primary" size="sm" label="Generate new keys" isLoading={regenBusy} onClick={() => void handleRegenerateKeys()} />
                      <Button variant="ghost" size="sm" label="Cancel" onClick={() => { setRegenOpen(false); setRegenPassword(''); setRegenError(null); }} />
                    </HStack>
                  </VStack>
                )}
              </VStack>

              <Divider />

              {/* Biometric Login (WebAuthn) */}
              <VStack gap={2} width="100%" hAlign="start">
                <HStack gap={2} align="center">
                  <FingerprintIcon width={16} height={16} />
                  <Text style={{ fontWeight: 600 }}>Biometric Login</Text>
                </HStack>
                {bioError && <Banner status="error" title={bioError} />}
                {bioAvailable ? (
                  <>
                    <Text type="supporting" size="sm">
                      Enroll this device&apos;s platform authenticator (fingerprint, Face ID, or Windows Hello) for faster sign-in.
                    </Text>
                    <HStack gap={2} align="end" width="100%">
                      <div style={{ flex: 1 }}>
                        <TextInput
                          label="Device label"
                          placeholder="e.g. My Laptop"
                          value={bioLabel}
                          onChange={setBioLabel}
                        />
                      </div>
                      <Button
                        variant="secondary"
                        size="sm"
                        label="Enroll"
                        isLoading={bioBusy}
                        onClick={() => void handleEnrollBiometrics()}
                      />
                    </HStack>
                  </>
                ) : (
                  <Text type="supporting" size="sm">
                    Biometric login is not supported in this browser or requires HTTPS / localhost with a platform authenticator.
                  </Text>
                )}

                {bioCreds.length > 0 && (
                  <VStack gap={2} width="100%">
                    {bioCreds.map((c) => (
                      <HStack
                        key={c.id}
                        justify="between"
                        align="center"
                        padding={2}
                        width="100%"
                        style={{ border: '1px solid var(--color-border)', borderRadius: '8px' }}
                      >
                        <VStack gap={0} hAlign="start">
                          <Text size="sm" style={{ fontWeight: 500 }}>{c.label}</Text>
                          <Text type="supporting" size="sm">
                            Added {new Date(c.createdAt).toLocaleDateString()}
                            {c.lastUsedAt ? ` · Last used ${new Date(c.lastUsedAt).toLocaleDateString()}` : ''}
                          </Text>
                        </VStack>
                        <Button variant="ghost" size="sm" label="Remove" onClick={() => void handleRemoveBiometric(c.id)} />
                      </HStack>
                    ))}
                  </VStack>
                )}
              </VStack>
            </VStack>
          )}

          {/* BLOCKED CONTACTS TAB */}
          {tab === 'blocked' && (
            <VStack gap={4} width="100%" hAlign="start">
              <Heading level={3}>Blocked Contacts</Heading>
              <Text type="supporting" size="sm">
                Blocked users cannot send you messages, start chats, or accept your invites.
              </Text>
              {blockError && <Banner status="error" title={blockError} />}
              <HStack gap={2} align="end" width="100%">
                <div style={{ flex: 1 }}>
                  <TextInput
                    label="Block by username"
                    placeholder="username"
                    value={blockUsername}
                    onChange={setBlockUsername}
                  />
                </div>
                <Button variant="secondary" size="sm" label="Block" isLoading={blockBusy} onClick={() => void handleBlockUser()} />
              </HStack>

              <Divider />

              {state.blockedUsers.length === 0 ? (
                <Text type="supporting" size="sm">No blocked contacts.</Text>
              ) : (
                <VStack gap={2} width="100%">
                  {state.blockedUsers.map((b) => (
                    <HStack
                      key={b.userId}
                      justify="between"
                      align="center"
                      padding={2}
                      width="100%"
                      style={{ border: '1px solid var(--color-border)', borderRadius: '8px' }}
                    >
                      <VStack gap={0} hAlign="start">
                        <Text size="sm" style={{ fontWeight: 500 }}>@{b.username}</Text>
                        <Text type="supporting" size="sm">
                          Blocked {new Date(b.blockedAt).toLocaleDateString()}
                        </Text>
                      </VStack>
                      <Button variant="ghost" size="sm" label="Unblock" onClick={() => void handleUnblockUser(b.userId, b.username)} />
                    </HStack>
                  ))}
                </VStack>
              )}
            </VStack>
          )}

          {/* DEVICE MANAGEMENT TAB */}
          {tab === 'devices' && (
            <VStack gap={4} width="100%" hAlign="start">
              <HStack justify="between" align="center" width="100%">
                <Heading level={3}>Device Management</Heading>
                {sessions.length > 1 && (
                  <Button variant="secondary" size="sm" label="Sign out other devices" onClick={() => void handleRevokeOthers()} />
                )}
              </HStack>
              <Text type="supporting" size="sm">
                Active sessions signed in to your account.
              </Text>
              {sessionsLoading ? (
                <Text type="supporting" size="sm">Loading devices…</Text>
              ) : sessions.length === 0 ? (
                <Text type="supporting" size="sm">No active sessions found.</Text>
              ) : (
                <VStack gap={2} width="100%">
                  {sessions.map((s) => (
                    <HStack
                      key={s.id}
                      justify="between"
                      align="center"
                      padding={3}
                      width="100%"
                      style={{ border: '1px solid var(--color-border)', borderRadius: '8px' }}
                    >
                      <VStack gap={0} hAlign="start">
                        <HStack gap={2} align="center">
                          <Text size="sm" style={{ fontWeight: 600 }}>{s.deviceLabel}</Text>
                          {s.current && (
                            <Text type="supporting" size="sm">(This device)</Text>
                          )}
                        </HStack>
                        <Text type="supporting" size="sm">
                          Signed in {new Date(s.createdAt).toLocaleDateString()} · Active {new Date(s.lastActiveAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </Text>
                      </VStack>
                      {!s.current && (
                        <Button variant="ghost" size="sm" label="Revoke" onClick={() => void handleRevokeSession(s.id)} />
                      )}
                    </HStack>
                  ))}
                </VStack>
              )}
            </VStack>
          )}

          {/* NOTIFICATION SETTINGS TAB */}
          {tab === 'notifications' && (
            <VStack gap={4} width="100%" hAlign="start">
              <Heading level={3}>Notification Settings</Heading>
              <Switch
                label="Sound alerts"
                description="Play a subtle tone when a new message arrives."
                value={state.notifications.soundEnabled}
                onChange={(v) => controller.updateNotifications({ soundEnabled: v })}
              />
              <Divider />
              <Switch
                label="Desktop notifications"
                description="Show browser notifications for incoming messages when not viewing the chat."
                value={state.notifications.desktopEnabled}
                onChange={(v) => void toggleDesktopNotifications(v)}
              />
              <Divider />
              <Switch
                label="Message previews"
                description="Include decrypted message text inside desktop notifications."
                value={state.notifications.showPreview}
                onChange={(v) => controller.updateNotifications({ showPreview: v })}
              />
              <Divider />
              <Switch
                label="Time-locked message alerts"
                description="Notify immediately when a recipient opens or misses a time-locked message."
                value={state.notifications.timeLockAlerts}
                onChange={(v) => controller.updateNotifications({ timeLockAlerts: v })}
              />
            </VStack>
          )}
        </VStack>
      </Dialog>

      {freshRecoveryKeys && (
        <RecoveryKeysDialog
          isOpen
          username={user.username}
          keys={freshRecoveryKeys}
          title="Your New Security Keys"
          onClose={() => setFreshRecoveryKeys(null)}
        />
      )}
    </>
  );
}
