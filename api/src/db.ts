import { PrismaClient } from '@prisma/client';

/**
 * The single Prisma client for the API process.
 * The schema is the one copied from the legacy panel (../prisma/schema.prisma),
 * so both apps can point at the same database during the migration.
 */
const prisma = new PrismaClient();

export default prisma;
