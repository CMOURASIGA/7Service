import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../', import.meta.url)));
const allowedImages = {
  postgres: 'postgres:16',
  auth: /^(?:supabase\/(?:gotrue|auth)):[a-zA-Z0-9._-]+$/,
  smtp: /^(?:axllent\/mailpit|mailhog\/mailhog):[a-zA-Z0-9._-]+$/,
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
  for (const image of [allowedImages.postgres, officialAuth, localSmtp]) {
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
    postgres: 'postgres:16',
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
        ...process.env,
        CFISCAL_LAB_GOTRUE_IMAGE: output.auth,
        CFISCAL_LAB_SMTP_IMAGE: output.smtp,
        CFISCAL_LAB_PG_PASSWORD: randomBytes(24).toString('hex'),
        CFISCAL_LAB_JWT_SECRET: randomBytes(48).toString('hex'),
      };
      const compose = resolve(root, 'scripts/cfiscal-access-gotrue-local.compose.yml');
      const project = 'cfiscal-auth-' + randomBytes(5).toString('hex');
      const args = ['compose', '-p', project, '-f', compose];
      try {
        execFileSync('docker', [...args, 'up', '-d', '--pull', 'never', '--no-build', '--wait'], {
          env,
          encoding: 'utf8',
          timeout: 100000,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        console.log('CFISCAL_ACCESS_GOTRUE_BOOT=LOCAL_CONTAINERS_STARTED');
        // Do not imply Access activation or an authorized consultation from
        // a standalone GoTrue /health response. The original Access activation
        // RPC and migration chain must be verified in a separately reviewed
        // integration fixture before any invitation is issued.
        console.log('CFISCAL_ACCESS_GOTRUE_INVITE=NOT_RUN');
        console.log('CFISCAL_ACCESS_GOTRUE_ACTIVATION=NOT_RUN');
        console.log('CFISCAL_ACCESS_GOTRUE_LOGIN=NOT_RUN');
        console.log('CFISCAL_ACCESS_GOTRUE_CFISCAL=NOT_RUN');
        console.error(
          'CFISCAL_ACCESS_GOTRUE_REASON=original_Access_activation_fixture_not_verified',
        );
        process.exitCode = 3;
      } catch (error) {
        console.error('CFISCAL_ACCESS_GOTRUE_BOOT=FAILED');
        console.error('CFISCAL_ACCESS_GOTRUE_REASON=local_container_start_failed');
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
