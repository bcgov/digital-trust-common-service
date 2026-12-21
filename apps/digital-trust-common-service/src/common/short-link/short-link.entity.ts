import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';

import { Tenant } from '../../tenant/tenant.entity';

@Entity({ name: 'short_link' })
@Index('uq_short_link_tenant_code', ['tenantId', 'code'], { unique: true })
@Index('idx_short_link_expires_at', ['expiresAt', 'id'])
@Index('idx_short_link_revoked_at', ['revokedAt', 'id'], {
  where: '"revoked_at" IS NOT NULL',
})
export class ShortLink {
  @PrimaryGeneratedColumn('uuid')
  public id!: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  public tenantId!: string;

  @ManyToOne(() => Tenant, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'tenant_id' })
  public tenant!: Tenant;

  @Column({ type: 'text' })
  public code!: string;

  @Column({ name: 'target_url', type: 'text' })
  public targetUrl!: string;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  public expiresAt!: Date;

  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  public revokedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  public createdAt!: Date;
}
