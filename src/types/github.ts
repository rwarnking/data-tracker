export interface GitHubRepositoryAddress {
  id: string;
  owner: string;
  repository: string;
  url: string;
}

export interface GitHubDatabaseConfiguration extends GitHubRepositoryAddress {
  name: string;
  token?: string;
  configuredAt?: string;
  committedTimezone?: string;
  lastRemoteSha?: string;
  lastCommitAt?: string;
  lastSyncedAt?: string;
  trackerFileIds: Record<string, string>;
  committedTrackerIds: string[];
}

export interface GitHubConfigurationState {
  version: 1;
  activeDatabaseId: string;
  databases: GitHubDatabaseConfiguration[];
}
