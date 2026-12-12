import { computed, nextTick, ref, type Ref } from "vue";
import QRCode from "qrcode";
import { decodeDatabaseQr, encodeDatabaseQr } from "../services/databaseQr";
import { generateSecurePassphrase } from "../services/encryption";
import { LocalStorageEncryptionKeyStorage } from "../services/encryptionKeyStorage";
import { parseGitHubRepositoryUrl } from "../services/githubRepository";
import type {
  GitHubConfigurationState,
  GitHubDatabaseConfiguration,
} from "../types/github";
import { getErrorMessage } from "../utils/errors";

/**
 * Form state for adding or editing a GitHub database: connection fields,
 * encryption-key fields, and the credential QR code flow.
 */
export function useDatabaseEditor(
  configuration: Ref<GitHubConfigurationState>,
) {
  const keyStorage = new LocalStorageEncryptionKeyStorage();
  const databaseEditorOpen = ref(false);
  const editingDatabaseId = ref<string | null>(null);
  const connectionUrl = ref("");
  const connectionToken = ref("");
  const rememberToken = ref(false);
  const connectionError = ref("");
  const encryptionError = ref("");
  const encryptionNotice = ref("");
  const encryptionPassphrase = ref("");
  const generatedPassphrase = ref("");
  const showPassphrase = ref(false);
  const rememberEncryptionKey = ref(false);
  const storedEncryptionKeyAvailable = ref(false);
  const qrImage = ref("");
  const qrError = ref("");
  const qrScannerOpen = ref(false);
  let qrGeneration = 0;

  const editingActiveDatabase = computed(
    () =>
      editingDatabaseId.value !== null &&
      editingDatabaseId.value === configuration.value.activeDatabaseId,
  );

  function updateStoredEncryptionKeyStatus(
    databaseId = configuration.value.activeDatabaseId,
  ): void {
    try {
      storedEncryptionKeyAvailable.value = keyStorage.get(databaseId) !== null;
    } catch (error) {
      encryptionError.value = getErrorMessage(error);
    }
  }

  function prepareNewDatabase(): void {
    closeQrCode();
    qrScannerOpen.value = false;
    databaseEditorOpen.value = true;
    editingDatabaseId.value = null;
    connectionError.value = "";
    encryptionError.value = "";
    encryptionNotice.value = "";
    connectionUrl.value = "";
    connectionToken.value = "";
    rememberToken.value = false;
    encryptionPassphrase.value = "";
    generatedPassphrase.value = "";
    rememberEncryptionKey.value = false;
    showPassphrase.value = false;
    storedEncryptionKeyAvailable.value = false;
  }

  function addDatabase(): void {
    prepareNewDatabase();
    void focusDatabaseEditor();
  }

  function editDatabase(
    database: GitHubDatabaseConfiguration,
    activeToken: string,
  ): void {
    prepareNewDatabase();
    editingDatabaseId.value = database.id;
    connectionUrl.value = database.url;
    connectionToken.value =
      database.token ?? (editingActiveDatabase.value ? activeToken : "");
    rememberToken.value = Boolean(database.token);
    updateStoredEncryptionKeyStatus(database.id);
    rememberEncryptionKey.value = storedEncryptionKeyAvailable.value;
    void focusDatabaseEditor();
  }

  async function focusDatabaseEditor(): Promise<void> {
    await nextTick();
    document.getElementById("github-settings-title")?.scrollIntoView({
      behavior: "smooth",
      block: "start",
    });
  }

  function closeDatabaseEditor(): void {
    databaseEditorOpen.value = false;
    editingDatabaseId.value = null;
    qrScannerOpen.value = false;
    closeQrCode();
    connectionUrl.value = "";
    connectionToken.value = "";
    encryptionPassphrase.value = "";
    generatedPassphrase.value = "";
  }

  function resetForSettings(): void {
    closeDatabaseEditor();
    encryptionError.value = "";
    encryptionNotice.value = "";
    encryptionPassphrase.value = "";
    generatedPassphrase.value = "";
    rememberEncryptionKey.value = false;
    showPassphrase.value = false;
    connectionError.value = "";
    updateStoredEncryptionKeyStatus();
  }

  function generatePassphrase(): void {
    encryptionError.value = "";
    encryptionNotice.value = "";
    try {
      generatedPassphrase.value = generateSecurePassphrase();
      encryptionPassphrase.value = generatedPassphrase.value;
      showPassphrase.value = true;
    } catch (error) {
      encryptionError.value = getErrorMessage(error);
    }
  }

  async function copyGeneratedPassphrase(): Promise<void> {
    encryptionError.value = "";
    encryptionNotice.value = "";
    try {
      await navigator.clipboard.writeText(generatedPassphrase.value);
      encryptionNotice.value = "Generated passphrase copied.";
    } catch (error) {
      encryptionError.value = `Could not copy the passphrase: ${getErrorMessage(error)}`;
    }
  }

  async function showDatabaseQr(): Promise<void> {
    qrError.value = "";
    const generation = ++qrGeneration;
    try {
      const stored = editingDatabaseId.value
        ? keyStorage.get(editingDatabaseId.value)
        : null;
      const value = encodeDatabaseQr({
        url: connectionUrl.value,
        token: connectionToken.value,
        passphrase: encryptionPassphrase.value || stored?.passphrase || "",
      });
      if (
        !window.confirm(
          "This QR code contains your GitHub token and encryption passphrase. Anyone who scans or photographs it can access your database. Continue?",
        )
      ) {
        return;
      }
      const image = await QRCode.toDataURL(value, {
        errorCorrectionLevel: "M",
        margin: 2,
        width: 320,
      });
      if (generation === qrGeneration && databaseEditorOpen.value) {
        qrImage.value = image;
      }
    } catch (error) {
      if (generation === qrGeneration && databaseEditorOpen.value) {
        qrError.value = `Could not create the database QR code: ${getErrorMessage(error)}`;
      }
    }
  }

  function applyScannedDatabaseQr(value: string): void {
    qrScannerOpen.value = false;
    qrError.value = "";
    try {
      const credentials = decodeDatabaseQr(value);
      const address = parseGitHubRepositoryUrl(credentials.url);
      if (editingDatabaseId.value && editingDatabaseId.value !== address.id) {
        throw new Error(
          "This QR code belongs to a different repository. The saved URL cannot be changed.",
        );
      }
      if (
        !editingDatabaseId.value &&
        configuration.value.databases.some(
          (database) => database.id === address.id,
        )
      ) {
        throw new Error(
          "This repository is already configured. Edit it from the database list.",
        );
      }
      if (!editingDatabaseId.value) {
        connectionUrl.value = credentials.url;
      }
      connectionToken.value = credentials.token;
      encryptionPassphrase.value = credentials.passphrase;
      generatedPassphrase.value = "";
    } catch (error) {
      qrError.value = getErrorMessage(error);
    }
  }

  function closeQrCode(): void {
    qrGeneration += 1;
    qrImage.value = "";
    qrError.value = "";
  }

  function dispose(): void {
    qrGeneration += 1;
  }

  return {
    keyStorage,
    databaseEditorOpen,
    editingDatabaseId,
    editingActiveDatabase,
    connectionUrl,
    connectionToken,
    rememberToken,
    connectionError,
    encryptionError,
    encryptionNotice,
    encryptionPassphrase,
    generatedPassphrase,
    showPassphrase,
    rememberEncryptionKey,
    storedEncryptionKeyAvailable,
    qrImage,
    qrError,
    qrScannerOpen,
    updateStoredEncryptionKeyStatus,
    addDatabase,
    editDatabase,
    closeDatabaseEditor,
    resetForSettings,
    generatePassphrase,
    copyGeneratedPassphrase,
    showDatabaseQr,
    applyScannedDatabaseQr,
    closeQrCode,
    dispose,
  };
}
