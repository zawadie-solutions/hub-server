# Removing Google tokens from existing sign-in sessions

**Proposed. Not run.** For whoever administers the hub's database.

Before this change Ombeni kept each person's Google tokens, unencrypted, in
`hub_sessions.data` (at `$.ombeni.googleTokens`). The app now removes them from
a session the next time that person uses Ombeni. Rows for people who only use
other parts of the hub keep them until the session ends, so this clears those.

## Before you start

1. The new code is deployed. Run earlier, the old code writes the tokens back.
2. A token key is set in production: `OMBENI_TOKEN_KEY` or `SESSION_SECRET` in
   the environment. A generated `data/session-secret.txt` does not count. Without
   a key the app logs `No token key` and still keeps tokens in the session: set
   one first. Do not change a key that is already in use.

## 1. Count

```sql
SELECT COUNT(*) FROM hub_sessions
WHERE JSON_VALID(data) AND JSON_CONTAINS_PATH(data, 'one', '$.ombeni.googleTokens');
```

## 2. Back up

```sql
CREATE TABLE hub_sessions_tokens_backup LIKE hub_sessions;

INSERT INTO hub_sessions_tokens_backup
SELECT * FROM hub_sessions
WHERE JSON_VALID(data) AND JSON_CONTAINS_PATH(data, 'one', '$.ombeni.googleTokens');
```

The backup holds the unencrypted tokens. Drop it in step 4, and don't export it.

## 3. Strip

Only rows whose person already has a Google entry in `ombeni_people` (connected,
or deliberately disconnected) are changed. For anyone else the session may hold
the only copy, which SQL cannot encrypt: leave it, and the app moves it across
when they next open Ombeni. So nobody has to reconnect.

```sql
UPDATE hub_sessions s
JOIN ombeni_people p
  ON p.email = CONVERT(LOWER(JSON_UNQUOTE(JSON_EXTRACT(s.data, '$.ombeni.user.email'))) USING utf8mb4) COLLATE utf8mb4_general_ci
SET s.data = JSON_REMOVE(s.data, '$.ombeni.googleTokens')
WHERE JSON_VALID(s.data)
  AND JSON_CONTAINS_PATH(s.data, 'one', '$.ombeni.googleTokens')
  AND JSON_CONTAINS_PATH(p.data, 'one', '$.google');
```

Run the count again: what is left belongs to people with no stored entry.

## 4. Check, then drop the backup

Sign in as someone who had connected Google and confirm today's meetings show.
Then, within a day or so:

```sql
DROP TABLE hub_sessions_tokens_backup;
```

## Rollback

Rolling back the code does not need the data restored: the old code reads the
stored copy in `ombeni_people` first. To restore the session rows anyway, while
the backup still exists:

```sql
UPDATE hub_sessions s
JOIN hub_sessions_tokens_backup b ON b.sid = s.sid
SET s.data = b.data;
```

This also undoes any other change made to those sessions since the backup.
Signed-out or expired sessions are not recreated.

## Not covered

Database backups taken before the cleanup still contain the tokens until they
age out.
