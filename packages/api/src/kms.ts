import { randomUUID } from 'node:crypto';
import type { SqlExecutor } from '../../projector/src/index.ts';
import { ApiHttpError } from './types.ts';

export interface KmsProvider {
  createKey(studentId: string): Promise<string>;
  destroyKey(keyRef: string): Promise<void>;
  isKeyDestroyed(keyRef: string): Promise<boolean>;
}

export class InMemoryKmsProvider implements KmsProvider {
  private readonly activeKeys = new Set<string>();
  private readonly destroyedKeys = new Set<string>();

  async createKey(studentId: string): Promise<string> {
    const keyRef = `kms://local/${studentId}/${randomUUID()}`;
    this.activeKeys.add(keyRef);
    return keyRef;
  }

  async destroyKey(keyRef: string): Promise<void> {
    this.activeKeys.delete(keyRef);
    this.destroyedKeys.add(keyRef);
  }

  async isKeyDestroyed(keyRef: string): Promise<boolean> {
    return this.destroyedKeys.has(keyRef);
  }
}

export interface EraseStudentCryptoResult {
  erased: true;
  studentId: string;
  keyRef: string;
  keyDestroyed: true;
}

export async function eraseStudentWithCryptoShredding(
  db: SqlExecutor,
  kms: KmsProvider,
  input: {
    familyId: string;
    studentId: string;
    requestedByAccountId: string;
  },
): Promise<EraseStudentCryptoResult> {
  const res = await db.query<{ encryption_key_ref: string }>(
    `SELECT encryption_key_ref
     FROM students
     WHERE id = $1 AND family_id = $2`,
    [input.studentId, input.familyId],
  );
  const student = res.rows[0];
  if (!student) {
    throw new ApiHttpError(404, 'STUDENT_NOT_FOUND', 'Estudante não encontrado nesta família');
  }

  await db.query(`SELECT erase_student($1, $2)`, [input.studentId, input.requestedByAccountId]);
  await kms.destroyKey(student.encryption_key_ref);

  return {
    erased: true,
    studentId: input.studentId,
    keyRef: student.encryption_key_ref,
    keyDestroyed: true,
  };
}
