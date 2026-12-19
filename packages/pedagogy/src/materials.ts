import type { SqlExecutor } from '../../projector/src/index.ts';
import type {
  LearningMaterialRecord,
  MaterialAudience,
  MaterialType,
} from './types.ts';

interface MaterialRow {
  id: string;
  curriculum_version_id: string | null;
  family_id: string | null;
  skill_key: string | null;
  subject: 'PORTUGUES' | 'MATEMATICA' | 'GERAL';
  target_grade: number | null;
  audience: MaterialAudience;
  material_type: MaterialType;
  title: string;
  summary: string;
  body_markdown: string;
  external_url: string | null;
  estimated_minutes: number;
  tags: string[];
  review_status: LearningMaterialRecord['reviewStatus'];
  created_by_account_id: string | null;
  created_at: Date | string;
}

const VALID_AUDIENCES = new Set<string>(['STUDENT', 'PARENT', 'TEACHER', 'ALL']);
const VALID_SUBJECTS = new Set<string>(['PORTUGUES', 'MATEMATICA', 'GERAL']);
const VALID_TYPES = new Set<string>([
  'STUDY_GUIDE',
  'READING_TEXT',
  'WORKED_EXAMPLES',
  'PARENT_GUIDE',
  'TEACHER_PLAN',
  'EXTERNAL_LINK',
  'BOOK_RECOMMENDATION',
]);

function mapMaterialRow(r: MaterialRow): LearningMaterialRecord {
  return {
    id: r.id,
    curriculumVersionId: r.curriculum_version_id,
    familyId: r.family_id,
    isOfficial: r.family_id === null,
    skillKey: r.skill_key,
    subject: r.subject,
    targetGrade: r.target_grade,
    audience: r.audience,
    materialType: r.material_type,
    title: r.title,
    summary: r.summary,
    bodyMarkdown: r.body_markdown,
    externalUrl: r.external_url,
    estimatedMinutes: r.estimated_minutes,
    tags: r.tags ?? [],
    reviewStatus: r.review_status,
    createdByAccountId: r.created_by_account_id,
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : new Date(r.created_at).toISOString(),
  };
}

export interface ListLearningMaterialsOptions {
  familyId: string;
  audience?: string | null;
  subject?: string | null;
  targetGrade?: number | null;
  skillKey?: string | null;
  materialType?: string | null;
  search?: string | null;
  childOnly?: boolean;
}

export async function listLearningMaterials(
  db: SqlExecutor,
  opts: ListLearningMaterialsOptions,
): Promise<LearningMaterialRecord[]> {
  const conditions: string[] = [
    `(family_id IS NULL OR family_id = $1)`,
    `review_status = 'PUBLISHED'`,
  ];
  const params: unknown[] = [opts.familyId];

  if (opts.childOnly) {
    conditions.push(`audience IN ('STUDENT', 'ALL')`);
  }

  if (opts.audience && VALID_AUDIENCES.has(opts.audience)) {
    params.push(opts.audience);
    const idx = params.length;
    conditions.push(`(audience = $${idx} OR audience = 'ALL')`);
  }

  if (opts.subject && VALID_SUBJECTS.has(opts.subject)) {
    params.push(opts.subject);
    conditions.push(`subject = $${params.length}`);
  }

  if (typeof opts.targetGrade === 'number' && Number.isInteger(opts.targetGrade)) {
    params.push(opts.targetGrade);
    conditions.push(`target_grade = $${params.length}`);
  }

  if (opts.skillKey && opts.skillKey.trim() !== '') {
    params.push(opts.skillKey.trim());
    conditions.push(`skill_key = $${params.length}`);
  }

  if (opts.materialType && VALID_TYPES.has(opts.materialType)) {
    params.push(opts.materialType);
    conditions.push(`material_type = $${params.length}`);
  }

  if (opts.search && opts.search.trim() !== '') {
    params.push(`%${opts.search.trim()}%`);
    const idx = params.length;
    conditions.push(
      `(title ILIKE $${idx} OR summary ILIKE $${idx} OR body_markdown ILIKE $${idx} OR COALESCE(skill_key, '') ILIKE $${idx})`,
    );
  }

  const res = await db.query<MaterialRow>(
    `SELECT id, curriculum_version_id, family_id, skill_key, subject, target_grade,
            audience, material_type, title, summary, body_markdown, external_url,
            estimated_minutes, tags, review_status, created_by_account_id, created_at
     FROM learning_materials
     WHERE ${conditions.join(' AND ')}
     ORDER BY (family_id IS NOT NULL) DESC, COALESCE(target_grade, 99) ASC, title ASC`,
    params,
  );
  return res.rows.map(mapMaterialRow);
}

export async function getLearningMaterialById(
  db: SqlExecutor,
  input: { familyId: string; materialId: string; childOnly?: boolean },
): Promise<LearningMaterialRecord | null> {
  const childClause = input.childOnly ? `AND audience IN ('STUDENT', 'ALL')` : '';
  const res = await db.query<MaterialRow>(
    `SELECT id, curriculum_version_id, family_id, skill_key, subject, target_grade,
            audience, material_type, title, summary, body_markdown, external_url,
            estimated_minutes, tags, review_status, created_by_account_id, created_at
     FROM learning_materials
     WHERE id = $1
       AND (family_id IS NULL OR family_id = $2)
       AND review_status = 'PUBLISHED'
       ${childClause}
     LIMIT 1`,
    [input.materialId, input.familyId],
  );
  const row = res.rows[0];
  return row ? mapMaterialRow(row) : null;
}

export interface CreateFamilyMaterialInput {
  familyId: string;
  createdByAccountId: string;
  skillKey?: string | null;
  subject: 'PORTUGUES' | 'MATEMATICA' | 'GERAL';
  targetGrade?: number | null;
  audience: MaterialAudience;
  materialType: MaterialType;
  title: string;
  summary: string;
  bodyMarkdown: string;
  externalUrl?: string | null;
  estimatedMinutes?: number;
  tags?: string[];
}

export async function createFamilyLearningMaterial(
  db: SqlExecutor,
  input: CreateFamilyMaterialInput,
): Promise<LearningMaterialRecord> {
  const title = (input.title ?? '').trim();
  const summary = (input.summary ?? '').trim();
  const bodyMarkdown = (input.bodyMarkdown ?? '').trim();
  if (title.length < 2 || title.length > 160) {
    throw new Error('Título deve ter entre 2 e 160 caracteres.');
  }
  if (!summary || !bodyMarkdown) {
    throw new Error('Resumo e conteúdo são obrigatórios.');
  }
  if (!VALID_SUBJECTS.has(input.subject)) {
    throw new Error('Disciplina inválida.');
  }
  if (!VALID_AUDIENCES.has(input.audience)) {
    throw new Error('Público-alvo inválido.');
  }
  if (!VALID_TYPES.has(input.materialType)) {
    throw new Error('Tipo de material inválido.');
  }
  const externalUrl = input.externalUrl?.trim() ? input.externalUrl.trim() : null;
  if (externalUrl && !/^https?:\/\//i.test(externalUrl)) {
    throw new Error('A URL externa deve começar com http:// ou https://.');
  }
  const estimatedMinutes = input.estimatedMinutes ?? 10;
  if (!Number.isInteger(estimatedMinutes) || estimatedMinutes < 1 || estimatedMinutes > 240) {
    throw new Error('estimatedMinutes deve ser um inteiro entre 1 e 240.');
  }

  const res = await db.query<MaterialRow>(
    `INSERT INTO learning_materials (
       curriculum_version_id, family_id, skill_key, subject, target_grade,
       audience, material_type, title, summary, body_markdown,
       external_url, estimated_minutes, tags, review_status, created_by_account_id
     ) VALUES (
       NULL, $1, $2, $3, $4,
       $5, $6, $7, $8, $9,
       $10, $11, $12, 'PUBLISHED', $13
     )
     RETURNING id, curriculum_version_id, family_id, skill_key, subject, target_grade,
               audience, material_type, title, summary, body_markdown, external_url,
               estimated_minutes, tags, review_status, created_by_account_id, created_at`,
    [
      input.familyId,
      input.skillKey?.trim() || null,
      input.subject,
      input.targetGrade ?? null,
      input.audience,
      input.materialType,
      title,
      summary,
      bodyMarkdown,
      externalUrl,
      estimatedMinutes,
      input.tags ?? [],
      input.createdByAccountId,
    ],
  );
  return mapMaterialRow(res.rows[0]!);
}

export async function deleteFamilyLearningMaterial(
  db: SqlExecutor,
  input: { familyId: string; materialId: string },
): Promise<boolean> {
  const res = await db.query<{ id: string }>(
    `DELETE FROM learning_materials
     WHERE id = $1 AND family_id = $2
     RETURNING id`,
    [input.materialId, input.familyId],
  );
  return res.rows.length > 0;
}
