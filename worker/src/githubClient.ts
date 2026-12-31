export interface GitHubUserProfile {
  id: string;
  login: string;
  created_at: string;
}

export interface CommitBlocklistParams {
  owner: string;
  repo: string;
  branch: string;
  path: string;
  token: string;
  content: string;
  message: string;
}

export interface GitHubGateway {
  exchangeOAuthCode(params: {
    code: string;
    clientId: string;
    clientSecret: string;
  }): Promise<string>;
  fetchGitHubUser(accessToken: string): Promise<GitHubUserProfile>;
  commitBlocklistFile(
    params: CommitBlocklistParams,
  ): Promise<{ commitSha: string }>;
}

function encodeUtf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

export class FetchGitHubGateway implements GitHubGateway {
  constructor(private fetchImpl: typeof fetch = fetch) {}

  async exchangeOAuthCode(params: {
    code: string;
    clientId: string;
    clientSecret: string;
  }): Promise<string> {
    const res = await this.fetchImpl(
      "https://github.com/login/oauth/access_token",
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "User-Agent": "X-Filter-for-SBBlueV-Worker",
        },
        body: JSON.stringify({
          client_id: params.clientId,
          client_secret: params.clientSecret,
          code: params.code,
        }),
      },
    );

    if (!res.ok) {
      throw new Error(`GitHub OAuth token exchange failed: HTTP ${res.status}`);
    }
    const data = (await res.json()) as {
      access_token?: string;
      error?: string;
      error_description?: string;
    };
    if (!data.access_token) {
      throw new Error(
        `GitHub OAuth error: ${data.error_description ?? data.error ?? "missing access_token"}`,
      );
    }
    return data.access_token;
  }

  async fetchGitHubUser(accessToken: string): Promise<GitHubUserProfile> {
    const res = await this.fetchImpl("https://api.github.com/user", {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${accessToken}`,
        "User-Agent": "X-Filter-for-SBBlueV-Worker",
      },
    });
    if (!res.ok) {
      throw new Error(`GitHub /user failed: HTTP ${res.status}`);
    }
    const data = (await res.json()) as {
      id?: number | string;
      login?: string;
      created_at?: string;
    };
    if (!data.id || !data.login || !data.created_at) {
      throw new Error("GitHub /user response missing id, login, or created_at");
    }
    return {
      id: String(data.id),
      login: data.login,
      created_at: data.created_at,
    };
  }

  async commitBlocklistFile(
    params: CommitBlocklistParams,
  ): Promise<{ commitSha: string }> {
    const apiBase = `https://api.github.com/repos/${params.owner}/${params.repo}/contents/${params.path}`;
    const headers = {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${params.token}`,
      "User-Agent": "X-Filter-for-SBBlueV-Worker",
      "Content-Type": "application/json",
    };

    // Fetch existing file SHA if present
    let existingSha: string | undefined;
    const getRes = await this.fetchImpl(
      `${apiBase}?ref=${encodeURIComponent(params.branch)}`,
      { headers },
    );
    if (getRes.ok) {
      const fileInfo = (await getRes.json()) as { sha?: string };
      existingSha = fileInfo.sha;
    } else if (getRes.status !== 404) {
      throw new Error(`GitHub GET contents failed: HTTP ${getRes.status}`);
    }

    const putRes = await this.fetchImpl(apiBase, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        message: params.message,
        content: encodeUtf8Base64(params.content),
        branch: params.branch,
        ...(existingSha ? { sha: existingSha } : {}),
      }),
    });

    if (!putRes.ok) {
      const errText = await putRes.text().catch(() => "");
      throw new Error(
        `GitHub PUT contents failed: HTTP ${putRes.status} ${errText.slice(0, 200)}`,
      );
    }

    const putData = (await putRes.json()) as { commit?: { sha?: string } };
    return { commitSha: putData.commit?.sha ?? "unknown" };
  }
}
