import type { SqlExecutor } from '../../projector/src/index.ts';
import type { Ring3Category, Ring3LogEntry, Ring3ProjectRecord } from './types.ts';

interface Ring3Row {
  id: string;
  family_id: string;
  student_id: string;
  title: string;
  category: Ring3Category;
  description: string;
  status: 'ACTIVE' | 'COMPLETED' | 'PAUSED';
  log_entries: Ring3LogEntry[];
  created_at: Date | string;
}

const VALID_CATEGORIES = new Set<string>([
  'ARTS', 'MUSIC', 'SPORTS', 'MAKER', 'LANGUAGES', 'VALUES', 'NATURE', 'OTHER',
]);

function mapRow(r: Ring3Row): Ring3ProjectRecord {
  return {
    id: r.id,
    familyId: r.family_id,
    studentId: r.student_id,
    title: r.title,
    category: r.category,
    description: r.description,
    status: r.status,
    logEntries: Array.isArray(r.log_entries) ? r.log_entries : [],
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : new Date(r.created_at).toISOString(),
  };
}

export async function createRing3Project(
  db: SqlExecutor,
  input: {
    familyId: string;
    studentId: string;
    title: string;
    category: Ring3Category;
    description?: string;
  },
): Promise<Ring3ProjectRecord> {
  const title = (input.title ?? '').trim();
  if (title.length < 2 || title.length > 120) {
    throw new Error('Título do projeto deve ter entre 2 e 120 caracteres.');
  }
  if (!VALID_CATEGORIES.has(input.category)) {
    throw new Error('Categoria de projeto inválida.');
  }
  const res = await db.query<Ring3Row>(
    `INSERT INTO ring3_projects (family_id, student_id, title, category, description)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, family_id, student_id, title, category, description, status, log_entries, created_at`,
    [input.familyId, input.studentId, title, input.category, (input.description ?? '').trim()],
  );
  return mapRow(res.rows[0]!);
}

export async function listRing3Projects(
  db: SqlExecutor,
  studentId: string,
): Promise<Ring3ProjectRecord[]> {
  const res = await db.query<Ring3Row>(
    `SELECT id, family_id, student_id, title, category, description, status, log_entries, created_at
     FROM ring3_projects
     WHERE student_id = $1
     ORDER BY created_at DESC`,
    [studentId],
  );
  return res.rows.map(mapRow);
}

export async function addRing3LogEntry(
  db: SqlExecutor,
  input: {
    familyId: string;
    studentId: string;
    projectId: string;
    note: string;
    minutes: number;
    date?: string;
  },
): Promise<Ring3ProjectRecord | null> {
  const note = (input.note ?? '').trim();
  if (!note) throw new Error('Anotação obrigatória.');
  const minutes = Number(input.minutes);
  if (!Number.isFinite(minutes) || minutes < 1 || minutes > 600) {
    throw new Error('Duração deve estar entre 1 e 600 minutos.');
  }
  const entry: Ring3LogEntry = {
    date: input.date ?? new Date().toISOString().slice(0, 10),
    note,
    minutes: Math.round(minutes),
  };
  const res = await db.query<Ring3Row>(
    `UPDATE ring3_projects
     SET log_entries = log_entries || $4::jsonb
     WHERE id = $1 AND student_id = $2 AND family_id = $3
     RETURNING id, family_id, student_id, title, category, description, status, log_entries, created_at`,
    [input.projectId, input.studentId, input.familyId, JSON.stringify([entry])],
  );
  return res.rows[0] ? mapRow(res.rows[0]) : null;
}

export async function updateRing3ProjectStatus(
  db: SqlExecutor,
  input: {
    familyId: string;
    studentId: string;
    projectId: string;
    status: 'ACTIVE' | 'COMPLETED' | 'PAUSED';
  },
): Promise<Ring3ProjectRecord | null> {
  const res = await db.query<Ring3Row>(
    `UPDATE ring3_projects
     SET status = $4
     WHERE id = $1 AND student_id = $2 AND family_id = $3
     RETURNING id, family_id, student_id, title, category, description, status, log_entries, created_at`,
    [input.projectId, input.studentId, input.familyId, input.status],
  );
  return res.rows[0] ? mapRow(res.rows[0]) : null;
}
