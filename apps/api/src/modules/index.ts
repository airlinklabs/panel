import type { FastifyInstance } from 'fastify'
import account from './account.ts'
import assistant from './assistant.ts'
import audit from './audit.ts'
import auth from './auth.ts'
import automations from './automations.ts'
import backups from './backups.ts'
import dashboard from './dashboard.ts'
import databases from './databases.ts'
import desktop from './desktop.ts'
import domains from './domains.ts'
import events from './events.ts'
import extensions from './extensions.ts'
import files from './files.ts'
import git from './git.ts'
import images from './images.ts'
import infra from './infra.ts'
import jobs from './jobs.ts'
import mcp from './mcp.ts'
import migrate from './migrate.ts'
import './metrics.ts'
import minecraft from './minecraft.ts'
import nodePorts from './node-ports.ts'
import nodeBackups from './nodebackups.ts'
import nodes from './nodes.ts'
import notifications from './notifications.ts'
import people from './people.ts'
import scanner from './scanner.ts'
import servers from './servers.ts'
import settings from './settings.ts'
import sites from './sites/index.ts'
import storage from './storage.ts'
import support from './support.ts'
import system from './system.ts'
import tunnels from './tunnels.ts'
import './traffic.ts'
import versions from './versions.ts'
import vmAdmin from './vm/admin.ts'
import vms from './vm/machines.ts'
import webhooks from './webhooks.ts'

export const modules: ((app: FastifyInstance) => void | Promise<void>)[] = [
  domains,
  auth,
  account,
  audit,
  events,
  images,
  jobs,
  nodes,
  nodePorts,
  storage,
  tunnels,
  servers,
  people,
  files,
  desktop,
  backups,
  versions,
  databases,
  infra,
  settings,
  automations,
  notifications,
  webhooks,
  dashboard,
  support,
  scanner,
  git,
  sites,
  extensions,
  minecraft,
  mcp,
  assistant,
  migrate,
  system,
  nodeBackups,
  vmAdmin,
  vms,
]
