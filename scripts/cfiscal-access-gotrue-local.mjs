import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../', import.meta.url)));
const allowedImages = {
  postgres: 'supabase/postgres:17.6.1.136',
  rest: 'postgrest/postgrest:v14.18',
  gateway: 'nginx:1.28-alpine',
  auth: /^supabase\/gotrue:v2\.177\.0$/,
  smtp: /^axllent\/mailpit:[a-zA-Z0-9._-]+$/,
};
export const block = (reason) => ({ ok: false, reason });
export function inspectConfig(env = process.env) {
  if (env.CFISCAL_ACCESS_GOTRUE_LAB_ENABLED !== 'true') return block('disabled_by_default');
  if (
    env.NODE_ENV === 'production' ||
    env.VERCEL ||
    env.VERCEL_ENV ||
    env.APP_ENV === 'production' ||
    env.NEXT_PUBLIC_APP_ENV === 'production'
  )
    return block('production_environment_denied');
  for (const key of [
    'NEXT_PUBLIC_SUPABASE_URL',
    'SUPABASE_URL',
    'DATABASE_URL',
    'CFISCAL_AVULSA_LAB_PG_URL',
    'SUPABASE_SERVICE_ROLE_KEY',
  ]) {
    if (env[key]) return block('external_configuration_denied_' + key);
  }
  // Next automatically loads these files even when a clean env is passed.
  if (
    ['.env', '.env.local', '.env.development', '.env.development.local'].some((name) =>
      existsSync(resolve(root, name)),
    )
  )
    return block('dotenv_files_denied_use_clean_checkout');
  if (env.CFISCAL_LAB_GOTRUE_IMAGE && !allowedImages.auth.test(env.CFISCAL_LAB_GOTRUE_IMAGE))
    return block('official_gotrue_image_required');
  if (env.CFISCAL_LAB_SMTP_IMAGE && !allowedImages.smtp.test(env.CFISCAL_LAB_SMTP_IMAGE))
    return block('local_mail_capture_image_required');
  return { ok: true };
}
export function inspectMigrations(directory = resolve(root, 'supabase/migrations')) {
  if (!existsSync(directory)) return block('access_migration_directory_missing');
  const files = readdirSync(directory)
    .filter((f) => /^\d+.*\.sql$/.test(f))
    .sort();
  if (!files.length) return block('access_migrations_missing');
  const contents = files.map((f) => readFileSync(resolve(directory, f), 'utf8')).join('\n');
  // These MUST be the real, already approved Access migrations, not synthetic copies.
  if (!contents.includes('activate_identity_after_auth_atomic'))
    return block('access_original_activation_migration_missing');
  if (!/\bidentities\b/i.test(contents)) return block('access_identities_migration_missing');
  return { ok: true, count: files.length };
}
export function runLocalPreflight(env = process.env, command = execFileSync) {
  if (Number(process.versions.node.split('.')[0]) < 22) return block('node22_required');
  const config = inspectConfig(env);
  if (!config.ok) return config;
  const migrations = inspectMigrations();
  if (!migrations.ok) return migrations;
  try {
    command('docker', ['info', '--format', '{{.ServerVersion}}'], {
      encoding: 'utf8',
      timeout: 7000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    return block('docker_engine_unavailable');
  }
  try {
    command('docker', ['compose', 'version'], {
      encoding: 'utf8',
      timeout: 7000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    return block('docker_compose_unavailable');
  }
  let available = [];
  try {
    available = String(
      command('docker', ['image', 'ls', '--format', '{{.Repository}}:{{.Tag}}'], {
        encoding: 'utf8',
        timeout: 7000,
        stdio: ['ignore', 'pipe', 'pipe'],
      }),
    )
      .split(/\r?\n/)
      .filter(Boolean);
  } catch {
    return block('docker_local_image_listing_unavailable');
  }
  const officialAuth =
    env.CFISCAL_LAB_GOTRUE_IMAGE ?? available.find((name) => allowedImages.auth.test(name));
  if (!officialAuth) return block('official_gotrue_image_not_cached');
  const localSmtp =
    env.CFISCAL_LAB_SMTP_IMAGE ?? available.find((name) => allowedImages.smtp.test(name));
  if (!localSmtp) return block('local_smtp_capture_image_not_cached');
  for (const image of [
    allowedImages.postgres,
    allowedImages.rest,
    allowedImages.gateway,
    officialAuth,
    localSmtp,
  ]) {
    try {
      command('docker', ['image', 'inspect', image, '--format', '{{.Id}}'], {
        encoding: 'utf8',
        timeout: 7000,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch {
      return block('docker_image_not_cached_' + image);
    }
  }
  if (
    !existsSync(resolve(root, 'node_modules/pg')) ||
    !existsSync(resolve(root, 'node_modules/next'))
  )
    return block('existing_node_dependencies_required_no_auto_install');
  return {
    ok: true,
    migrations: migrations.count,
    postgres: allowedImages.postgres,
    auth: officialAuth,
    smtp: localSmtp,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const output = runLocalPreflight();
  if (!output.ok) {
    console.error('CFISCAL_ACCESS_GOTRUE_PREFLIGHT=BLOCKED');
    console.error('CFISCAL_ACCESS_GOTRUE_REASON=' + output.reason);
    console.error('CFISCAL_ACCESS_GOTRUE_INVITE=NOT_RUN');
    process.exitCode = 2;
  } else {
    console.log('CFISCAL_ACCESS_GOTRUE_PREFLIGHT=PASS');
    console.log('CFISCAL_ACCESS_GOTRUE_MIGRATIONS=' + output.migrations);
    if (process.argv.includes('--run')) {
      // The user must opt in twice: local flag and explicit --run.
      // Only images already in Docker's cache are allowed. No migrations
      // from production, external SMTP or external network are used.
      const env = {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        CFISCAL_ACCESS_GOTRUE_LAB_ENABLED: 'true',
        CFISCAL_LAB_GOTRUE_IMAGE: output.auth,
        CFISCAL_LAB_SMTP_IMAGE: output.smtp,
        CFISCAL_LAB_PG_PASSWORD: randomBytes(24).toString('hex'),
        CFISCAL_LAB_JWT_SECRET: randomBytes(48).toString('hex'),
      };
      const compose = resolve(root, 'scripts/cfiscal-access-gotrue-local.compose.yml');
      const project = 'cfiscal-auth-' + randomBytes(5).toString('hex');
      const args = ['compose', '-p', project, '-f', compose];
      try {
        const { runIsolatedFixture } = await import('./cfiscal-access-runtime-fixture.mjs');
        await runIsolatedFixture(env, args);
        console.log('CFISCAL_ACCESS_GOTRUE_E2E=PASS');
      } catch (error) {
        const reason =
          error instanceof Error && /^fixture_[a-zA-Z0-9_.-]+$/.test(error.message)
            ? error.message
            : 'container_or_fixture_execution_failed';
        console.error('CFISCAL_ACCESS_GOTRUE_REASON=' + reason);
        const code = error?.code;
        if (typeof code === 'string' && /^[A-Z0-9_]{3,24}$/.test(code))
          console.error('CFISCAL_LAB_ERROR_CODE=' + code);
        if (
          !process.argv.includes('--reconcile-first-invite') &&
          (reason === 'container_or_fixture_execution_failed' ||
            reason.includes('readiness_timeout'))
        ) {
          try {
            const logs = execFileSync('docker', [...args, 'logs', '--no-color', '--tail', '30'], {
              env,
              encoding: 'utf8',
              timeout: 8000,
              stdio: ['ignore', 'pipe', 'pipe'],
            });
            const safe = (logs + '\n' + String(error?.stderr ?? ''))
              .replaceAll(env.CFISCAL_LAB_PG_PASSWORD, '[redacted]')
              .replaceAll(env.CFISCAL_LAB_JWT_SECRET, '[redacted]')
              .replace(/(?:eyJ[A-Za-z0-9_-]+\.){1,2}[A-Za-z0-9_-]+/g, '[redacted]')
              .split(/\r?\n/)
              .filter((line) =>
                /error|fatal|unhealthy|failed|denied|invalid|not found|cannot|missing|exited/i.test(
                  line,
                ),
              );
            for (const line of safe.slice(-22))
              console.error('CFISCAL_LAB_DIAG ' + line.slice(0, 280));
          } catch {
            console.error('CFISCAL_LAB_DIAG=container_logs_unavailable');
          }
        }
        process.exitCode = 3;
      } finally {
        try {
          execFileSync('docker', [...args, 'down', '--volumes', '--remove-orphans'], {
            env,
            encoding: 'utf8',
            timeout: 40000,
            stdio: ['ignore', 'pipe', 'pipe'],
          });
        } catch {
          console.error('CFISCAL_ACCESS_GOTRUE_CLEANUP=CHECK_LOCAL_DOCKER_PROJECT_' + project);
          process.exitCode = 3;
        }
      }
    }
  }
}
