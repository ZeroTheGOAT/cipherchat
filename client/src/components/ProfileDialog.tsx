import { useEffect, useRef, useState } from 'react';
import { Avatar } from '@astryxdesign/core/Avatar';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Divider } from '@astryxdesign/core/Divider';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import { useAppState, controller } from '../state/app.tsx';

const USERNAME_RE = /^[a-z0-9_]{3,20}$/;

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
    default:
      return fallback;
  }
}

export function ProfileDialog({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const state = useAppState();
  const showToast = useToast();
  const backupFileRef = useRef<HTMLInputElement | null>(null);
  const [stealthBusy, setStealthBusy] = useState(false);

  // username editing
  const [editingUsername, setEditingUsername] = useState(false);
  const [usernameDraft, setUsernameDraft] = useState('');
  const [usernameBusy, setUsernameBusy] = useState(false);
  const [usernameError, setUsernameError] = useState<string | null>(null);

  // password change
  const [editingPassword, setEditingPassword] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  // encrypted backup
  const [exportedKey, setExportedKey] = useState<string | null>(null);
  const [backupBusy, setBackupBusy] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreFileText, setRestoreFileText] = useState<string | null>(null);
  const [restoreFileName, setRestoreFileName] = useState<string | null>(null);
  const [restoreKey, setRestoreKey] = useState('');
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);

  // account deletion
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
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
  }, [isOpen]);

  const user = state.user;
  if (!user) return null;

  const lanIp = state.networkInfo?.lanIps[0] ?? null;
  const currentPort = window.location.port ? `:${window.location.port}` : '';
  const lanUrl = lanIp ? `${window.location.protocol}//${lanIp}${currentPort}` : null;

  async function saveUsername() {
    const uname = usernameDraft.trim().toLowerCase();
    if (!USERNAME_RE.test(uname)) {
      setUsernameError('Use 3–20 lowercase letters, numbers, or underscores.');
      return;
    }
    setUsernameBusy(true);
    setUsernameError(null);
    const res = await controller.changeUsername(uname);
    setUsernameBusy(false);
    if (!res.ok) {
      setUsernameError(errorMessage(res.error, 'Could not update username.'));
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
      setPasswordError(errorMessage(res.error, 'Could not update password.'));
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
    const result = await controller.exportEncryptedBackup();
    setBackupBusy(false);
    if (!result) return;
    setExportedKey(result.recoveryKey);
    const blob = new Blob([JSON.stringify(result.backup, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cipherchat-backup-${user!.username}.cipherchat`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast({ body: 'Encrypted backup downloaded' });
  }

  async function handleRestoreBackup() {
    if (!restoreFileText || !restoreKey.trim()) {
      setRestoreError('Select a backup file and enter your recovery key.');
      return;
    }
    setRestoreBusy(true);
    setRestoreError(null);
    const res = await controller.restoreEncryptedBackup(restoreFileText, restoreKey);
    setRestoreBusy(false);
    if (!res.ok) {
      setRestoreError(errorMessage(res.error, 'Restore failed.'));
      return;
    }
    setRestoring(false);
    setRestoreFileText(null);
    setRestoreFileName(null);
    setRestoreKey('');
    showToast({ body: `Restored ${res.messagesRestored ?? 0} messages` });
  }

  async function confirmDelete() {
    if (!deletePassword) {
      setDeleteError('Enter your password to confirm.');
      return;
    }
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

  async function signOut() {
    onClose();
    await controller.logout();
  }

  return (
    <Dialog isOpen={isOpen} onOpenChange={(open) => (open ? null : onClose())} width={440} maxHeight="85dvh">
      <VStack gap={4} width="100%">
        <DialogHeader title="Profile" />

        {/* Identity */}
        <VStack gap={3} width="100%">
          <HStack gap={3} align="center" justify="between" width="100%">
            <HStack gap={3} align="center">
              <Avatar name={user.username} size="lg" />
              <VStack gap={0} hAlign="start">
                <Heading level={3}>@{user.username}</Heading>
              </VStack>
            </HStack>
            {!editingUsername && (
              <Button
                variant="secondary"
                size="sm"
                label="Edit"
                onClick={() => {
                  setUsernameDraft(user.username);
                  setUsernameError(null);
                  setEditingUsername(true);
                }}
              />
            )}
          </HStack>

          {editingUsername && (
            <VStack gap={2} width="100%">
              <TextInput
                label="New username"
                value={usernameDraft}
                onChange={setUsernameDraft}
                autoComplete="username"
              />
              {usernameError && <Banner status="error" title={usernameError} />}
              <HStack gap={2} justify="end" width="100%">
                <Button variant="secondary" size="sm" label="Cancel" onClick={() => setEditingUsername(false)} />
                <Button
                  variant="primary"
                  size="sm"
                  label="Save"
                  isLoading={usernameBusy}
                  onClick={() => void saveUsername()}
                />
              </HStack>
            </VStack>
          )}
        </VStack>

        <Divider />
        <Switch
          label="Stealth mode"
          description="Appear offline and hide your last-seen and typing status."
          value={user.stealthMode}
          isLoading={stealthBusy}
          isDisabled={stealthBusy}
          changeAction={async (enabled) => {
            setStealthBusy(true);
            const result = await controller.setStealthMode(enabled);
            setStealthBusy(false);
            if (!result.ok) showToast({ body: 'Could not update stealth mode.' });
          }}
        />
        <Divider />

        {/* Password */}
        <VStack gap={2} width="100%">
          {!editingPassword ? (
            <HStack justify="between" align="center" width="100%">
              <Text type="label">Password</Text>
              <Button
                variant="secondary"
                size="sm"
                label="Change password"
                onClick={() => {
                  setPasswordError(null);
                  setEditingPassword(true);
                }}
              />
            </HStack>
          ) : (
            <VStack gap={2} width="100%">
              <Text type="label">Change password</Text>
              <TextInput
                label="Current password"
                type="password"
                value={currentPassword}
                onChange={setCurrentPassword}
                autoComplete="current-password"
              />
              <TextInput
                label="New password"
                type="password"
                value={newPassword}
                onChange={setNewPassword}
                placeholder="At least 8 characters"
                autoComplete="new-password"
              />
              <TextInput
                label="Confirm new password"
                type="password"
                value={confirmPassword}
                onChange={setConfirmPassword}
                autoComplete="new-password"
              />
              {passwordError && <Banner status="error" title={passwordError} />}
              <HStack gap={2} justify="end" width="100%">
                <Button variant="secondary" size="sm" label="Cancel" onClick={() => setEditingPassword(false)} />
                <Button
                  variant="primary"
                  size="sm"
                  label="Update"
                  isLoading={passwordBusy}
                  onClick={() => void savePassword()}
                />
              </HStack>
            </VStack>
          )}
        </VStack>

        <Divider />

        {/* Encrypted Backup & Recovery */}
        <VStack gap={2} width="100%" hAlign="start">
          <HStack justify="between" align="center" width="100%">
            <Text type="label">Chat backup</Text>
            <HStack gap={2}>
              <Button
                variant="secondary"
                size="sm"
                label="Export"
                isLoading={backupBusy}
                onClick={() => void handleExportBackup()}
              />
              <Button
                variant="secondary"
                size="sm"
                label="Restore"
                onClick={() => {
                  setRestoring((v) => !v);
                  setRestoreError(null);
                }}
              />
            </HStack>
          </HStack>

          {exportedKey && (
            <VStack gap={2} width="100%">
              <Banner
                status="info"
                title="Save your recovery key"
                description={exportedKey}
              />
              <Button
                variant="secondary"
                size="sm"
                label="Copy recovery key"
                onClick={() => {
                  void navigator.clipboard.writeText(exportedKey).then(() => showToast({ body: 'Recovery key copied' }));
                }}
              />
            </VStack>
          )}

          {restoring && (
            <VStack gap={2} width="100%">
              <input
                ref={backupFileRef}
                type="file"
                accept=".cipherchat,.json"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  setRestoreFileName(file.name);
                  void file.text().then(setRestoreFileText);
                }}
              />
              <HStack gap={2} align="center" width="100%">
                <Button
                  variant="secondary"
                  size="sm"
                  label={restoreFileName ?? 'Choose backup file'}
                  onClick={() => backupFileRef.current?.click()}
                />
              </HStack>
              <TextInput
                label="Recovery key"
                value={restoreKey}
                onChange={setRestoreKey}
                placeholder="XXXX-XXXX-XXXX-XXXX-..."
              />
              {restoreError && <Banner status="error" title={restoreError} />}
              <HStack gap={2} justify="end" width="100%">
                <Button variant="secondary" size="sm" label="Cancel" onClick={() => setRestoring(false)} />
                <Button
                  variant="primary"
                  size="sm"
                  label="Restore chats"
                  isLoading={restoreBusy}
                  onClick={() => void handleRestoreBackup()}
                />
              </HStack>
            </VStack>
          )}
        </VStack>

        {lanUrl && (
          <>
            <Divider />
            <HStack justify="between" align="center" width="100%">
              <VStack gap={0} hAlign="start">
                <Text type="label">Local network</Text>
                <Text type="supporting" size="sm">
                  {lanUrl}
                </Text>
              </VStack>
              <Button
                variant="secondary"
                size="sm"
                label="Copy"
                onClick={() => {
                  void navigator.clipboard.writeText(lanUrl).then(() => showToast({ body: 'LAN URL copied' }));
                }}
              />
            </HStack>
          </>
        )}

        <Divider />

        {/* Session & Delete */}
        {!confirmingDelete ? (
          <HStack justify="between" align="center" width="100%">
            <Button
              variant="ghost"
              size="sm"
              label="Delete account"
              onClick={() => {
                setDeleteError(null);
                setConfirmingDelete(true);
              }}
            />
            <Button variant="secondary" size="sm" label="Sign out" onClick={() => void signOut()} />
          </HStack>
        ) : (
          <VStack gap={2} width="100%">
            <Banner status="warning" title="This permanently deletes your account and messages." />
            <TextInput
              label="Password"
              type="password"
              value={deletePassword}
              onChange={setDeletePassword}
              placeholder="Enter password to confirm"
              autoComplete="current-password"
            />
            {deleteError && <Banner status="error" title={deleteError} />}
            <HStack gap={2} justify="end" width="100%">
              <Button variant="secondary" size="sm" label="Cancel" onClick={() => setConfirmingDelete(false)} />
              <Button
                variant="destructive"
                size="sm"
                label="Delete permanently"
                isLoading={deleteBusy}
                onClick={() => void confirmDelete()}
              />
            </HStack>
          </VStack>
        )}
      </VStack>
    </Dialog>
  );
}
