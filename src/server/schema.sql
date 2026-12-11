CREATE TABLE IF NOT EXISTS people (
    id text PRIMARY KEY, name text NOT NULL, email text UNIQUE, password text,
    subject text UNIQUE, kind text NOT NULL DEFAULT 'user', owner boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS tokens (
    digest text PRIMARY KEY, person text NOT NULL REFERENCES people, label text NOT NULL,
    expires timestamptz, created timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS invites (digest text PRIMARY KEY, email text NOT NULL, expires timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS groups (id text PRIMARY KEY, name text UNIQUE NOT NULL);
CREATE TABLE IF NOT EXISTS group_members (group_id text REFERENCES groups, person text REFERENCES people, PRIMARY KEY(group_id,person));
CREATE TABLE IF NOT EXISTS topics (slug text PRIMARY KEY, name text NOT NULL, seq integer NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS missions (
    id text PRIMARY KEY, topic text REFERENCES topics, title text NOT NULL, description text NOT NULL DEFAULT '',
    created timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS mission_statuses (
    id text PRIMARY KEY, name text NOT NULL UNIQUE CHECK (btrim(name) <> ''),
    color text NOT NULL, position integer NOT NULL
);
INSERT INTO mission_statuses(id,name,color,position)
    SELECT initial.* FROM (VALUES ('open','Open','slate',0),('in-progress','In progress','amber',1),('done','Done','violet',2))
    AS initial(id,name,color,position) WHERE NOT EXISTS (SELECT 1 FROM mission_statuses);
ALTER TABLE missions ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'open' REFERENCES mission_statuses(id);
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='missions' AND column_name='archived') THEN
        UPDATE missions SET status='done' WHERE archived;
        ALTER TABLE missions DROP COLUMN archived;
    END IF;
END $$;
ALTER TABLE people ADD COLUMN IF NOT EXISTS admin boolean NOT NULL DEFAULT false;
ALTER TABLE invites ADD COLUMN IF NOT EXISTS admin boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS members (mission text REFERENCES missions, principal text NOT NULL, PRIMARY KEY(mission,principal));
CREATE TABLE IF NOT EXISTS repos (mission text REFERENCES missions, name text NOT NULL, remote text NOT NULL, branch text NOT NULL,
    recovery text, status jsonb NOT NULL DEFAULT '{}', PRIMARY KEY(mission,name));
CREATE TABLE IF NOT EXISTS threads (
    id text PRIMARY KEY, mission text NOT NULL REFERENCES missions, title text NOT NULL, kind text NOT NULL,
    external_key text, created timestamptz DEFAULT now(), UNIQUE(mission,external_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS hosted_titles ON threads(mission,lower(title)) WHERE kind IN ('main','hosted');
CREATE TABLE IF NOT EXISTS agents (
    id text PRIMARY KEY, name text UNIQUE NOT NULL, instructions text NOT NULL, model text NOT NULL, creator text REFERENCES people
);
CREATE TABLE IF NOT EXISTS participants (thread text REFERENCES threads, principal text NOT NULL, PRIMARY KEY(thread,principal));
CREATE TABLE IF NOT EXISTS skills (
    id text PRIMARY KEY, name text UNIQUE NOT NULL, body text NOT NULL, remote text, ref text, path text,
    revision text, creator text REFERENCES people, sync_error text
);
CREATE TABLE IF NOT EXISTS attachments (skill text REFERENCES skills, target text NOT NULL, PRIMARY KEY(skill,target));
CREATE TABLE IF NOT EXISTS messages (
    id bigserial PRIMARY KEY, thread text NOT NULL REFERENCES threads, author text NOT NULL, source text NOT NULL, body text NOT NULL,
    origin_key text, commits jsonb NOT NULL DEFAULT '{}', actor text NOT NULL, created timestamptz NOT NULL DEFAULT now(),
    embedding real[], UNIQUE(thread, origin_key)
);
CREATE INDEX IF NOT EXISTS message_text ON messages USING gin(to_tsvector('english',body));
CREATE INDEX IF NOT EXISTS message_thread ON messages(thread,id);
CREATE TABLE IF NOT EXISTS sessions (
    id text PRIMARY KEY, thread text REFERENCES threads, agent text REFERENCES agents, native text,
    delivered bigint[] NOT NULL DEFAULT '{}', UNIQUE(thread,agent)
);
CREATE TABLE IF NOT EXISTS runs (
    id text PRIMARY KEY, session text REFERENCES sessions, dispatcher text REFERENCES people, trigger bigint REFERENCES messages,
    status text NOT NULL, readers text[] NOT NULL, grants jsonb NOT NULL DEFAULT '{}', token_digest text UNIQUE,
    model text NOT NULL, instructions text NOT NULL, partial text NOT NULL DEFAULT '', error text,
    created timestamptz NOT NULL DEFAULT now(), updated timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS active_session ON runs(session) WHERE status IN ('queued','working','interrupted','stopping');
CREATE TABLE IF NOT EXISTS run_inputs (
    id bigserial PRIMARY KEY, run text REFERENCES runs, message bigint REFERENCES messages, kind text NOT NULL, sent boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS questions (
    id text PRIMARY KEY, run text REFERENCES runs, request jsonb NOT NULL, prompt jsonb NOT NULL, answer jsonb, answered_by text REFERENCES people,
    sent boolean NOT NULL DEFAULT false, blocking boolean NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS subscriptions (person text REFERENCES people, thread text REFERENCES threads, mode text NOT NULL,
    seen bigint NOT NULL DEFAULT 0, PRIMARY KEY(person,thread));
CREATE TABLE IF NOT EXISTS notifications (
    id bigserial PRIMARY KEY, person text REFERENCES people, thread text REFERENCES threads, message bigint REFERENCES messages,
    run text REFERENCES runs, reason text NOT NULL, summary text NOT NULL, seen boolean NOT NULL DEFAULT false, created timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS devices (endpoint text PRIMARY KEY, person text REFERENCES people, subscription jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS routines (
    id text PRIMARY KEY, name text NOT NULL, owner_id text REFERENCES people, command text NOT NULL,
    repos jsonb NOT NULL DEFAULT '[]', enabled boolean NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS jobs (
    id text PRIMARY KEY, routine text REFERENCES routines, owner_id text REFERENCES people, payload jsonb NOT NULL, status text NOT NULL,
    token_digest text UNIQUE, output text NOT NULL DEFAULT '', created timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS oidc_flows (
    state text PRIMARY KEY, nonce text NOT NULL, verifier text NOT NULL, expires timestamptz NOT NULL, cli boolean NOT NULL DEFAULT false
);
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='missions' AND column_name='creator') THEN
        ALTER TABLE missions ADD COLUMN creator text REFERENCES people;
        UPDATE missions m SET creator=one.person FROM (
            SELECT mission,min(person) AS person FROM (
                SELECT mission,p.id AS person FROM members JOIN people p ON p.id=principal WHERE p.kind='user'
                UNION SELECT mission,p.id FROM members JOIN group_members g ON g.group_id=principal JOIN people p ON p.id=g.person WHERE p.kind='user'
            ) humans GROUP BY mission HAVING count(*)=1
        ) one WHERE one.mission=m.id;
    END IF;
END $$;
ALTER TABLE missions ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'mission' CHECK(kind IN ('mission','workspace','bot')),
    ADD COLUMN IF NOT EXISTS private boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS agent text REFERENCES agents;
CREATE SEQUENCE IF NOT EXISTS standalone_mission_seq;
ALTER TABLE missions ALTER COLUMN topic DROP NOT NULL;
UPDATE missions SET topic=NULL WHERE kind<>'mission' AND topic IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS canonical_bot ON missions(creator,agent) WHERE kind='bot';
ALTER TABLE threads ADD COLUMN IF NOT EXISTS creator text REFERENCES people,
    ADD COLUMN IF NOT EXISTS ephemeral boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS archived boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS auto_title boolean NOT NULL DEFAULT false;
CREATE OR REPLACE FUNCTION can_read(uid text, mid text) RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT EXISTS(SELECT 1 FROM missions m WHERE m.id=mid AND ((m.private AND m.creator=uid) OR (NOT m.private AND (
        EXISTS(SELECT 1 FROM people WHERE id=uid AND (owner OR admin))
        OR EXISTS(SELECT 1 FROM members WHERE mission=mid AND (principal=uid OR principal IN
            (SELECT group_id FROM group_members WHERE person=uid)))))))
$$;
CREATE OR REPLACE FUNCTION can_read_context(uid text, run_id text, mid text, tid text DEFAULT NULL)
RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT can_read(uid,mid) AND (
        run_id IS NULL OR EXISTS (
            SELECT 1 FROM runs r WHERE r.id=run_id AND r.status='working' AND r.dispatcher=uid
            AND (r.grants ? mid OR r.grants ? tid OR NOT EXISTS (
                SELECT 1 FROM unnest(r.readers) reader WHERE NOT can_read(reader,mid)
            ))
        )
    )
$$;
CREATE OR REPLACE FUNCTION can_chat(uid text, tid text) RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT EXISTS(SELECT 1 FROM threads t JOIN missions m ON m.id=t.mission WHERE t.id=tid AND can_read(uid,m.id)
        AND (m.kind='mission' OR t.creator=uid))
$$;
CREATE TABLE IF NOT EXISTS push_deliveries (notification bigint REFERENCES notifications, endpoint text NOT NULL, PRIMARY KEY(notification,endpoint));
ALTER TABLE skills ADD COLUMN IF NOT EXISTS files jsonb NOT NULL DEFAULT '{}';
ALTER TABLE agents ADD COLUMN IF NOT EXISTS effort text NOT NULL DEFAULT 'medium';
ALTER TABLE runs ADD COLUMN IF NOT EXISTS effort text NOT NULL DEFAULT 'medium';
ALTER TABLE runs ADD COLUMN IF NOT EXISTS working_thread text REFERENCES threads;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS native_turn text;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS links jsonb NOT NULL DEFAULT '[]';
ALTER TABLE routines ADD COLUMN IF NOT EXISTS directory text NOT NULL DEFAULT '.';
ALTER TABLE oidc_flows ADD COLUMN IF NOT EXISTS cli_return jsonb;
CREATE TABLE IF NOT EXISTS cli_codes (digest text PRIMARY KEY, person text REFERENCES people, challenge text NOT NULL, expires timestamptz NOT NULL);
ALTER TABLE people ADD COLUMN IF NOT EXISTS push_settings jsonb NOT NULL DEFAULT '{"mentions":true,"questions":true,"outcomes":true,"following":true}';
ALTER TABLE messages ADD COLUMN IF NOT EXISTS native_reply jsonb;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS next_input bigint REFERENCES messages;
ALTER TABLE skills ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS model_settings (singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), small_model text NOT NULL);
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='model_settings' AND column_name='wip') THEN
        ALTER TABLE model_settings RENAME COLUMN wip TO small_model;
    END IF;
END $$;
INSERT INTO model_settings(small_model) VALUES ('gpt-6-luna') ON CONFLICT DO NOTHING;
ALTER TABLE routines DROP COLUMN IF EXISTS hook_hash, DROP COLUMN IF EXISTS cron, DROP COLUMN IF EXISTS next_at;
CREATE TABLE IF NOT EXISTS webhooks (
    id text PRIMARY KEY, owner_id text NOT NULL REFERENCES people, name text NOT NULL
);
CREATE TABLE IF NOT EXISTS webhook_tokens (
    id text PRIMARY KEY, hook text NOT NULL REFERENCES webhooks ON DELETE CASCADE,
    name text NOT NULL, digest text NOT NULL UNIQUE, last_used timestamptz
);
CREATE TABLE IF NOT EXISTS webhook_deliveries (
    hook text REFERENCES webhooks ON DELETE CASCADE, sender text NOT NULL, delivery text NOT NULL,
    created timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(hook,sender,delivery)
);
CREATE TABLE IF NOT EXISTS routine_triggers (
    id text PRIMARY KEY, routine text NOT NULL REFERENCES routines ON DELETE CASCADE,
    webhook text REFERENCES webhooks ON DELETE CASCADE, cron text, timezone text NOT NULL DEFAULT 'UTC', next_at timestamptz,
    CHECK ((webhook IS NULL) <> (cron IS NULL)), UNIQUE(routine,webhook)
);
CREATE INDEX IF NOT EXISTS trigger_due ON routine_triggers(next_at) WHERE next_at IS NOT NULL;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS definition jsonb NOT NULL DEFAULT '{}';
ALTER TABLE agents ADD COLUMN IF NOT EXISTS private boolean NOT NULL DEFAULT false;
ALTER TABLE skills ADD COLUMN IF NOT EXISTS private boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS resource_invites (
    resource text NOT NULL, principal text NOT NULL, PRIMARY KEY(resource,principal)
);
CREATE OR REPLACE VIEW library_resources AS
    SELECT id,name,creator,private FROM agents UNION ALL SELECT id,name,creator,private FROM skills;
CREATE OR REPLACE FUNCTION can_introduce(uid text, resource_id text) RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT EXISTS(SELECT 1 FROM library_resources r WHERE r.id=resource_id AND (
        NOT r.private OR r.creator=uid OR EXISTS(SELECT 1 FROM people WHERE id=uid AND (admin OR owner))
        OR EXISTS(SELECT 1 FROM resource_invites i WHERE i.resource=r.id AND (i.principal=uid
            OR i.principal IN (SELECT group_id FROM group_members WHERE person=uid)))))
$$;
CREATE OR REPLACE FUNCTION can_discover(uid text, resource_id text) RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT can_introduce(uid,resource_id)
        OR EXISTS(SELECT 1 FROM members WHERE principal=resource_id AND can_read(uid,mission))
        OR EXISTS(SELECT 1 FROM attachments a JOIN missions m ON m.id=a.target WHERE a.skill=resource_id AND can_read(uid,m.id))
$$;
CREATE TABLE IF NOT EXISTS scoped_secrets (
    target text NOT NULL, name text NOT NULL, ciphertext bytea NOT NULL, checksum text NOT NULL,
    PRIMARY KEY(target,name)
);

ALTER TABLE messages ADD COLUMN IF NOT EXISTS silent boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS git_connections (
    id text PRIMARY KEY, owner_id text NOT NULL REFERENCES people, name text NOT NULL,
    origin text NOT NULL, username text NOT NULL, ciphertext bytea NOT NULL, UNIQUE(owner_id,name)
);
ALTER TABLE repos ADD COLUMN IF NOT EXISTS connection text REFERENCES git_connections;
ALTER TABLE skills ADD COLUMN IF NOT EXISTS git_owner text REFERENCES people,
    ADD COLUMN IF NOT EXISTS connection text REFERENCES git_connections,
    ADD COLUMN IF NOT EXISTS git_paused boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS last_fetch timestamptz;
ALTER TABLE repos ALTER COLUMN branch DROP NOT NULL;
ALTER TABLE repos ADD COLUMN IF NOT EXISTS read_only boolean GENERATED ALWAYS AS (branch IS NULL) STORED;
ALTER TABLE repos ADD COLUMN IF NOT EXISTS upstream text;
ALTER TABLE skills ADD COLUMN IF NOT EXISTS upstream text;

-- Host directories the operator configures. Paths live only in the configuration file.
CREATE TABLE IF NOT EXISTS folders (
    id text PRIMARY KEY, name text UNIQUE NOT NULL, owner text REFERENCES people, owner_email text NOT NULL,
    private boolean NOT NULL DEFAULT true, writable boolean NOT NULL DEFAULT false,
    configured boolean NOT NULL DEFAULT true, error text
);
CREATE TABLE IF NOT EXISTS folder_members (
    folder text REFERENCES folders, principal text NOT NULL, PRIMARY KEY(folder,principal)
);
-- Like mission access: a private folder is its owner's alone, and a shared one also reaches
-- invited people and groups, admins and the organisation owner
CREATE OR REPLACE FUNCTION can_use_folder(uid text, fid text) RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT EXISTS(SELECT 1 FROM folders f WHERE f.id=fid AND f.owner IS NOT NULL AND (f.owner=uid OR (NOT f.private AND (
        EXISTS(SELECT 1 FROM people p WHERE p.id=uid AND (p.owner OR p.admin))
        OR EXISTS(SELECT 1 FROM folder_members m WHERE m.folder=fid AND (m.principal=uid OR m.principal IN
            (SELECT group_id FROM group_members WHERE person=uid)))))))
$$;
-- A configured folder belongs to the account its owner email first matches
CREATE OR REPLACE FUNCTION claim_folders() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE folders SET owner=NEW.id WHERE owner IS NULL AND lower(owner_email)=lower(NEW.email);
    RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER claim_folders AFTER INSERT OR UPDATE OF email ON people
    FOR EACH ROW WHEN (NEW.email IS NOT NULL) EXECUTE FUNCTION claim_folders();

-- Everything in a mission's workspace directory, contributed by someone whose access it uses
CREATE TABLE IF NOT EXISTS workspace_entries (
    mission text REFERENCES missions, name text NOT NULL, kind text NOT NULL CHECK(kind IN ('repo','folder')),
    contributor text REFERENCES people, needs_transfer boolean NOT NULL DEFAULT true, PRIMARY KEY(mission,name)
);
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='repos' AND column_name='contributor') THEN
        DROP VIEW IF EXISTS repo_details;
        INSERT INTO workspace_entries SELECT mission,name,'repo',contributor,needs_transfer FROM repos ON CONFLICT DO NOTHING;
        ALTER TABLE repos DROP COLUMN contributor, DROP COLUMN needs_transfer;
    END IF;
    INSERT INTO workspace_entries(mission,name,kind) SELECT mission,name,'repo' FROM repos ON CONFLICT DO NOTHING;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='repo_entry') THEN
        ALTER TABLE repos ADD CONSTRAINT repo_entry FOREIGN KEY(mission,name) REFERENCES workspace_entries ON DELETE CASCADE;
    END IF;
END $$;
CREATE TABLE IF NOT EXISTS mission_folders (
    mission text, name text, folder text NOT NULL REFERENCES folders, path text NOT NULL DEFAULT '',
    writable boolean NOT NULL DEFAULT false, PRIMARY KEY(mission,name),
    FOREIGN KEY(mission,name) REFERENCES workspace_entries ON DELETE CASCADE
);
CREATE OR REPLACE VIEW repo_details AS
    SELECT r.mission,r.name,r.remote,r.branch,r.recovery,r.status,e.contributor,r.connection,e.needs_transfer,
        p.name AS contributor_name,r.read_only,coalesce(r.upstream,r.remote) AS upstream
    FROM repos r JOIN workspace_entries e USING(mission,name) LEFT JOIN people p ON p.id=e.contributor;
CREATE OR REPLACE VIEW folder_details AS
    SELECT m.mission,m.name,m.folder,f.name AS folder_name,m.path,m.writable AND f.writable AS writable,
        m.writable AS requested_writable,e.contributor,p.name AS contributor_name,e.needs_transfer,f.configured,f.error
    FROM mission_folders m JOIN workspace_entries e USING(mission,name) JOIN folders f ON f.id=m.folder
    LEFT JOIN people p ON p.id=e.contributor;
-- How a workspace entry appears in membership previews
CREATE OR REPLACE VIEW entry_labels AS
    SELECT e.mission,e.name,e.contributor,e.needs_transfer,
        e.mission||' / '||CASE WHEN r.read_only THEN r.remote ELSE e.name END AS label
    FROM workspace_entries e LEFT JOIN repos r USING(mission,name);

-- An entry stops working once its contributor can no longer read the mission or use its folder
CREATE OR REPLACE FUNCTION suspend_workspace_access() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    WITH lost AS (
        UPDATE workspace_entries e SET needs_transfer=true
        WHERE NOT needs_transfer AND contributor IS NOT NULL AND (NOT can_read(contributor,mission)
            OR EXISTS(SELECT 1 FROM mission_folders f WHERE f.mission=e.mission AND f.name=e.name
                AND NOT can_use_folder(e.contributor,f.folder)))
        RETURNING mission,name
    )
    UPDATE repos r SET connection=NULL FROM lost WHERE r.mission=lost.mission AND r.name=lost.name;
    RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER repo_member_loss AFTER DELETE ON members
    FOR EACH STATEMENT EXECUTE FUNCTION suspend_workspace_access();
CREATE OR REPLACE TRIGGER repo_group_loss AFTER DELETE ON group_members
    FOR EACH STATEMENT EXECUTE FUNCTION suspend_workspace_access();
CREATE OR REPLACE TRIGGER repo_admin_loss AFTER UPDATE OF admin,owner ON people
    FOR EACH STATEMENT EXECUTE FUNCTION suspend_workspace_access();
CREATE OR REPLACE TRIGGER folder_member_loss AFTER DELETE ON folder_members
    FOR EACH STATEMENT EXECUTE FUNCTION suspend_workspace_access();
CREATE OR REPLACE TRIGGER folder_access_loss AFTER UPDATE OF owner,private ON folders
    FOR EACH STATEMENT EXECUTE FUNCTION suspend_workspace_access();
DROP FUNCTION IF EXISTS suspend_repo_access();

-- Wakes the run supervisor when a run is queued or changes state. Postgres delivers one
-- notification per transaction on commit, and only rows that changed fire it.
CREATE OR REPLACE FUNCTION wake_supervisor() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM pg_notify('rally_runs', '');
    RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER wake_supervisor AFTER INSERT OR UPDATE OF status ON runs
    FOR EACH ROW EXECUTE FUNCTION wake_supervisor();

CREATE TABLE IF NOT EXISTS git_routes (
    id text PRIMARY KEY, source text NOT NULL, upstream text NOT NULL,
    scope text NOT NULL CHECK(scope IN ('repository','prefix')), UNIQUE(source,scope)
);
CREATE TABLE IF NOT EXISTS git_requests (
    mission text REFERENCES missions, remote text NOT NULL, identity text NOT NULL,
    dismissed boolean NOT NULL DEFAULT false, PRIMARY KEY(mission,identity)
);
CREATE OR REPLACE FUNCTION git_route_covers(repo_identity text) RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT EXISTS (
        SELECT 1 FROM git_routes WHERE
            (scope='repository' AND regexp_replace(rtrim(upstream,'/'),'[.]git$','')=repo_identity)
            OR (scope='prefix' AND starts_with(repo_identity,rtrim(upstream,'/')||'/'))
    )
$$;

CREATE TABLE IF NOT EXISTS agent_bindings (
    mission text REFERENCES missions, agent text REFERENCES agents, model text NOT NULL, effort text NOT NULL,
    PRIMARY KEY(mission,agent)
);
CREATE OR REPLACE FUNCTION bind_mission_agent() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE m missions;
BEGIN
    SELECT * INTO m FROM missions WHERE id=NEW.mission FOR UPDATE;
    IF EXISTS (SELECT 1 FROM agents WHERE id=NEW.principal) THEN
        IF m.agent IS NOT NULL AND m.agent<>NEW.principal THEN RAISE EXCEPTION 'This workspace already has its agent'; END IF;
        INSERT INTO agent_bindings SELECT NEW.mission,id,model,effort FROM agents WHERE id=NEW.principal ON CONFLICT DO NOTHING;
    ELSIF m.private AND NEW.principal IS DISTINCT FROM m.creator THEN RAISE EXCEPTION 'Make the mission non-private first';
    END IF;
    RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER bind_mission_agent BEFORE INSERT ON members FOR EACH ROW EXECUTE FUNCTION bind_mission_agent();
INSERT INTO agent_bindings SELECT mission,id,model,effort FROM members JOIN agents ON id=principal ON CONFLICT DO NOTHING;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS model text, ADD COLUMN IF NOT EXISTS effort text,
    ADD COLUMN IF NOT EXISTS through_id bigint NOT NULL DEFAULT 0;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 1;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS root_event bigint REFERENCES messages, ADD COLUMN IF NOT EXISTS started timestamptz;
ALTER TABLE model_settings ADD COLUMN IF NOT EXISTS loop_budget integer NOT NULL DEFAULT 12 CHECK(loop_budget>0);
CREATE TABLE IF NOT EXISTS dispatch_roots (message bigint PRIMARY KEY REFERENCES messages, remaining integer NOT NULL);
CREATE INDEX IF NOT EXISTS held_runs ON runs(trigger) WHERE status='held';
CREATE TABLE IF NOT EXISTS access_grants (
    id text PRIMARY KEY, origin text NOT NULL, target text NOT NULL, actions text[] NOT NULL,
    role text, issuer text NOT NULL REFERENCES people, delegable boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS grants_origin ON access_grants(origin);
CREATE TABLE IF NOT EXISTS access_requests (
    id text PRIMARY KEY, run text REFERENCES runs, target text NOT NULL, actions text[] NOT NULL, role text,
    reason text NOT NULL, decision text, created timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE routines ADD COLUMN IF NOT EXISTS origin text REFERENCES threads;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS origin text REFERENCES threads, ADD COLUMN IF NOT EXISTS root_event bigint REFERENCES messages;
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS policy jsonb;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS ceiling jsonb;
ALTER TABLE routines ADD COLUMN IF NOT EXISTS policy jsonb;
ALTER TABLE routines ADD COLUMN IF NOT EXISTS folders jsonb NOT NULL DEFAULT '[]';
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS policy jsonb;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS fork_through bigint NOT NULL DEFAULT 0;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS fork_path text;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS rollout text;
-- The developer instructions a session's native thread carries, when known
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS instructions text;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS routine_dispatch boolean NOT NULL DEFAULT false;
ALTER TABLE threads ADD COLUMN IF NOT EXISTS native_titled boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS voice_settings (
    singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), provider text NOT NULL, credential bytea NOT NULL
);
CREATE TABLE IF NOT EXISTS voice_calls (
    id text PRIMARY KEY, thread text NOT NULL REFERENCES threads, agent text NOT NULL REFERENCES agents,
    person text NOT NULL REFERENCES people, active boolean NOT NULL DEFAULT true, created timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS voice_call_agent ON voice_calls(thread,agent) WHERE active;
CREATE TABLE IF NOT EXISTS voice_delegations (
    call text REFERENCES voice_calls, id text NOT NULL, run text NOT NULL REFERENCES runs, result text,
    delivered boolean NOT NULL DEFAULT false, PRIMARY KEY(call,id)
);
CREATE INDEX IF NOT EXISTS voice_delegation_run ON voice_delegations(run);
