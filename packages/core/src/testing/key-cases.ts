/** Remote URL -> project key. The TypeScript function and the SQL backfill must agree on all of them. */
export const KEY_CASES: Array<[string | null, string | null]> = [
  ["https://gitlab.meeyproject.com/blockchain/meyfi-service.git", "gitlab.meeyproject.com/blockchain/meyfi-service"],
  ["git@gitlab.meeyproject.com:blockchain/meyfi_be.git", "gitlab.meeyproject.com/blockchain/meyfi_be"],
  ["ssh://git@gitlab.meeyproject.com:2222/blockchain/meyfi_be.git", "gitlab.meeyproject.com/blockchain/meyfi_be"],
  ["https://user:p@ss@GitHub.com/Org/Repo.git/", "github.com/org/repo"],
  ["https://github.com/org/repo", "github.com/org/repo"],
  ["D:\\x\\repo", null],
  ["D:/x/repo", null],
  ["/srv/git/repo.git", null],
  ["file:///srv/git/repo.git", null],
  ["", null],
  [null, null],
];
