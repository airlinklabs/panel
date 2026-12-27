import prisma from '../../db';
import { pictureForImage } from '../images/image-cover';
import type { SessionUser } from '../../types/app';
import {
  dockerVariantsFor,
  freePortsForNode,
  getCreationLimits,
  imageVariablesFor,
  readCreationSettings,
  type DockerVariant,
  type ImageVariable,
} from './servers.create';

export type CatalogNode = {
  id: number;
  name: string;
  address: string;
  allocatedPorts: number[];
  freePorts: number[];
};

export type CatalogImage = {
  id: number;
  name: string;
  description: string;
  startup: string;
  dockerVariants: DockerVariant[];
  variables: ImageVariable[];
  /** Cover picture URL: custom `meta.icon`, else the bundled game cover. */
  icon: string | null;
};

export type CreationCatalog = {
  canCreate: boolean;
  reason: 'SERVER_CREATION_DISABLED' | 'SERVER_LIMIT_REACHED' | null;
  limits: Awaited<ReturnType<typeof getCreationLimits>>;
  nodes: CatalogNode[];
  images: CatalogImage[];
  /** Admin-only: the server owner can be chosen on the creation form. */
  users: Array<{ id: number; username: string | null; email: string }>;
};

/** One payload for the user wizard and the admin form. Node keys never leave here. */
export async function getCreationCatalog(actor: SessionUser): Promise<CreationCatalog> {
  const [limits, settings, nodeRows, imageRows] = await Promise.all([
    getCreationLimits(actor),
    readCreationSettings(),
    prisma.node.findMany({
      select: { id: true, name: true, address: true },
      orderBy: { id: 'asc' },
    }),
    prisma.images.findMany({
      select: { id: true, name: true, description: true, dockerImages: true, variables: true, startup: true, meta: true },
      orderBy: { id: 'asc' },
    }),
  ]);

  let canCreate = actor.isAdmin;
  let reason: CreationCatalog['reason'] = null;
  if (!actor.isAdmin) {
    reason = 'SERVER_CREATION_DISABLED';
  }

  const nodes: CatalogNode[] = [];
  for (const node of nodeRows) {
    const ports = await freePortsForNode(node.id);
    nodes.push({
      ...node,
      allocatedPorts: ports.allocated,
      freePorts: ports.free,
    });
  }

  const images: CatalogImage[] = imageRows.map((image) => {
    let dockerVariants: DockerVariant[] = [];
    let variables: ImageVariable[] = [];
    try {
      dockerVariants = dockerVariantsFor(image.dockerImages);
    } catch {
      // A broken template is still listed; creation will report the exact error.
    }
    if (actor.isAdmin) {
      try {
        variables = imageVariablesFor(image.variables);
      } catch {
        variables = [];
      }
    }
    return {
      id: image.id,
      name: image.name?.trim() || `Image ${image.id}`,
      description: image.description?.trim() || '',
      startup: image.startup?.trim() || '',
      dockerVariants,
      variables,
      icon: pictureForImage(image),
    };
  });

  const users = actor.isAdmin
    ? await prisma.users.findMany({
        select: { id: true, username: true, email: true },
        orderBy: { id: 'asc' },
      })
    : [];

  return { canCreate, reason, limits, nodes, images, users };
}
