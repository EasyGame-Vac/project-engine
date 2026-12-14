-- v2 实体拆表迁移：nodes(根/系统/事项/历史版本) → items / systems / versions + item_parents
-- 注意：执行前请备份数据库。旧 nodes 表在数据迁移完成后删除。
SET FOREIGN_KEY_CHECKS = 0;

-- ---------------------------------------------------------------------------
-- 1. 新表
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS items (
  id VARCHAR(64) NOT NULL,
  project_id VARCHAR(64) NOT NULL,
  name VARCHAR(200) NOT NULL,
  goal TEXT NOT NULL,
  type VARCHAR(40) NOT NULL,
  status VARCHAR(20) NOT NULL,
  weight DOUBLE NOT NULL,
  sort_order INT NOT NULL,
  evaluation_type VARCHAR(20) NOT NULL,
  evaluation_config JSON NOT NULL,
  metadata JSON NOT NULL,
  constraints JSON NOT NULL,
  measured_progress DOUBLE NULL,
  owner VARCHAR(64) NULL,
  planned_start VARCHAR(10) NULL,
  planned_end VARCHAR(10) NULL,
  version INT NOT NULL DEFAULT 1,
  reopened_count INT NOT NULL DEFAULT 0,
  completed_at VARCHAR(32) NULL,
  created_at VARCHAR(32) NOT NULL,
  updated_at VARCHAR(32) NOT NULL,
  deleted_at VARCHAR(32) NULL,
  PRIMARY KEY (id),
  INDEX items_project_sort (project_id, sort_order),
  INDEX items_project_status (project_id, status),
  CONSTRAINT items_project_fk FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS systems (
  id VARCHAR(64) NOT NULL,
  project_id VARCHAR(64) NOT NULL,
  name VARCHAR(200) NOT NULL,
  description TEXT NOT NULL,
  status VARCHAR(20) NOT NULL,
  metadata JSON NOT NULL,
  version INT NOT NULL DEFAULT 1,
  completed_at VARCHAR(32) NULL,
  created_at VARCHAR(32) NOT NULL,
  updated_at VARCHAR(32) NOT NULL,
  deleted_at VARCHAR(32) NULL,
  PRIMARY KEY (id),
  INDEX systems_project_status (project_id, status),
  CONSTRAINT systems_project_fk FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS item_parents (
  item_id VARCHAR(64) NOT NULL,
  parent_id VARCHAR(64) NOT NULL,
  project_id VARCHAR(64) NOT NULL,
  PRIMARY KEY (item_id, parent_id),
  INDEX item_parents_parent (parent_id),
  INDEX item_parents_project (project_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 系统间关系（v2 新增，独立于事项与版本）
CREATE TABLE IF NOT EXISTS system_relations (
  project_id VARCHAR(64) NOT NULL,
  from_system_id VARCHAR(64) NOT NULL,
  to_system_id VARCHAR(64) NOT NULL,
  kind VARCHAR(40) NOT NULL,
  note TEXT NOT NULL,
  created_at VARCHAR(32) NOT NULL,
  PRIMARY KEY (project_id, from_system_id, to_system_id, kind),
  INDEX system_relations_to (project_id, to_system_id),
  CONSTRAINT system_relations_project_fk FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT system_relations_from_fk FOREIGN KEY (from_system_id) REFERENCES systems(id) ON DELETE CASCADE,
  CONSTRAINT system_relations_to_fk FOREIGN KEY (to_system_id) REFERENCES systems(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- versions 重建为独立字段（description 替代 goal，移除节点通用字段）
CREATE TABLE versions_v2 (
  id VARCHAR(64) NOT NULL,
  project_id VARCHAR(64) NOT NULL,
  name VARCHAR(200) NOT NULL,
  description TEXT NOT NULL,
  status VARCHAR(20) NOT NULL,
  sort_order INT NOT NULL,
  owner VARCHAR(64) NULL,
  planned_start VARCHAR(10) NULL,
  planned_end VARCHAR(10) NULL,
  metadata JSON NOT NULL,
  version INT NOT NULL DEFAULT 1,
  completed_at VARCHAR(32) NULL,
  created_at VARCHAR(32) NOT NULL,
  updated_at VARCHAR(32) NOT NULL,
  deleted_at VARCHAR(32) NULL,
  PRIMARY KEY (id),
  INDEX versions_project_sort (project_id, sort_order),
  INDEX versions_project_status (project_id, status),
  CONSTRAINT versions_project_fk_v2 FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- system_links 重建：node_id → item_id，system 指向 systems 表
CREATE TABLE system_links_v2 (
  project_id VARCHAR(64) NOT NULL,
  item_id VARCHAR(64) NOT NULL,
  system_id VARCHAR(64) NOT NULL,
  PRIMARY KEY (project_id, item_id, system_id),
  INDEX system_links_system (project_id, system_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- 2. 数据迁移：按 type 拆分 nodes
-- ---------------------------------------------------------------------------
INSERT INTO items (
  id, project_id, name, goal, type, status, weight, sort_order,
  evaluation_type, evaluation_config, metadata, constraints, measured_progress,
  owner, planned_start, planned_end, version, reopened_count,
  completed_at, created_at, updated_at, deleted_at
)
SELECT
  id, project_id, name, goal, type, status, weight, sort_order,
  evaluation_type, evaluation_config, metadata, constraints, measured_progress,
  owner, planned_start, planned_end, version, reopened_count,
  completed_at, created_at, updated_at, deleted_at
FROM nodes
WHERE type NOT IN ('system', 'version', 'root');

INSERT INTO systems (
  id, project_id, name, description, status, metadata, version,
  completed_at, created_at, updated_at, deleted_at
)
SELECT id, project_id, name, goal, status, metadata, version,
       completed_at, created_at, updated_at, deleted_at
FROM nodes
WHERE type = 'system';

-- 项目根节点（type='root'）迁移成初始版本，保持 project.root_id 不变
INSERT INTO versions_v2 (
  id, project_id, name, description, status, sort_order, owner,
  planned_start, planned_end, metadata, version, completed_at,
  created_at, updated_at, deleted_at
)
SELECT n.id, n.project_id, n.name, n.goal, n.status, n.sort_order, n.owner,
       n.planned_start, n.planned_end, n.metadata, n.version, n.completed_at,
       n.created_at, n.updated_at, n.deleted_at
FROM nodes n
WHERE n.id IN (SELECT root_id FROM projects)
  AND n.type = 'root'
  AND NOT EXISTS (SELECT 1 FROM versions_v2 v WHERE v.id = n.id);

-- 旧 versions 表的行也迁过来（避免重复 id）
INSERT INTO versions_v2 (
  id, project_id, name, description, status, sort_order, owner,
  planned_start, planned_end, metadata, version, completed_at,
  created_at, updated_at, deleted_at
)
SELECT v.id, v.project_id, v.name, v.goal, v.status, v.sort_order, v.owner,
       v.planned_start, v.planned_end, v.metadata, v.version, v.completed_at,
       v.created_at, v.updated_at, v.deleted_at
FROM versions v
WHERE NOT EXISTS (SELECT 1 FROM versions_v2 nv WHERE nv.id = v.id);

-- 事项容器归属：parent_id 指向事项或版本，系统不作为父容器
INSERT INTO item_parents (item_id, parent_id, project_id)
SELECT n.id, n.parent_id, n.project_id
FROM nodes n
WHERE n.type NOT IN ('system', 'version', 'root')
  AND n.parent_id IS NOT NULL
  AND EXISTS (SELECT 1 FROM items i WHERE i.id = n.id)
  AND NOT EXISTS (SELECT 1 FROM systems s WHERE s.id = n.parent_id);

-- 系统归属：旧 node_id 即事项 id
INSERT INTO system_links_v2 (project_id, item_id, system_id)
SELECT sl.project_id, sl.node_id, sl.system_id
FROM system_links sl
WHERE EXISTS (SELECT 1 FROM items i WHERE i.id = sl.node_id)
  AND EXISTS (SELECT 1 FROM systems s WHERE s.id = sl.system_id);

-- ---------------------------------------------------------------------------
-- 3. 替换旧表
-- ---------------------------------------------------------------------------
DROP TABLE IF EXISTS system_links;
RENAME TABLE system_links_v2 TO system_links;

DROP TABLE IF EXISTS versions;
RENAME TABLE versions_v2 TO versions;

-- 旧 nodes 上的外键在 FOREIGN_KEY_CHECKS=0 下直接删除
DROP TABLE IF EXISTS nodes;

-- 其他表仍残留指向已删除 nodes 的外键，必须清掉再按新实体重建。
ALTER TABLE criteria DROP FOREIGN KEY criteria_node_id_fkey;
ALTER TABLE evidence DROP FOREIGN KEY evidence_node_id_fkey;
ALTER TABLE dependencies
  DROP FOREIGN KEY dependencies_dependent_id_fkey,
  DROP FOREIGN KEY dependencies_prerequisite_id_fkey;
ALTER TABLE item_activity DROP FOREIGN KEY activity_node_fkey;
ALTER TABLE progress_records DROP FOREIGN KEY progress_records_node_fkey;

-- ---------------------------------------------------------------------------
-- 4. 补回关系表外键
-- ---------------------------------------------------------------------------
ALTER TABLE item_parents
  ADD CONSTRAINT item_parents_item_fk FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE;
ALTER TABLE dependencies
  ADD CONSTRAINT dependencies_prerequisite_fk FOREIGN KEY (prerequisite_id) REFERENCES items(id) ON DELETE CASCADE,
  ADD CONSTRAINT dependencies_dependent_fk FOREIGN KEY (dependent_id) REFERENCES items(id) ON DELETE CASCADE;
ALTER TABLE system_links
  ADD CONSTRAINT system_links_item_fk FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE,
  ADD CONSTRAINT system_links_system_fk FOREIGN KEY (system_id) REFERENCES systems(id) ON DELETE CASCADE,
  ADD CONSTRAINT system_links_project_fk FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE;
-- 先加可空列，回填后再补外键约束
ALTER TABLE criteria ADD COLUMN project_id VARCHAR(64) NULL AFTER node_id;
ALTER TABLE evidence ADD COLUMN project_id VARCHAR(64) NULL AFTER node_id;

UPDATE criteria c JOIN items i ON i.id = c.node_id SET c.project_id = i.project_id;
UPDATE criteria c JOIN systems s ON s.id = c.node_id SET c.project_id = s.project_id;
UPDATE evidence e JOIN items i ON i.id = e.node_id SET e.project_id = i.project_id;
UPDATE evidence e JOIN systems s ON s.id = e.node_id SET e.project_id = s.project_id;

-- 删除无法归属的孤儿行（旧数据理论不存在，但显式处理以保证约束可建）
DELETE FROM evidence_criteria WHERE evidence_id IN (SELECT id FROM evidence WHERE project_id IS NULL);
DELETE FROM criteria WHERE project_id IS NULL;
DELETE FROM evidence WHERE project_id IS NULL;

ALTER TABLE criteria
  MODIFY project_id VARCHAR(64) NOT NULL,
  ADD CONSTRAINT criteria_project_fk FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  ADD INDEX criteria_project (project_id);
ALTER TABLE evidence
  MODIFY project_id VARCHAR(64) NOT NULL,
  ADD CONSTRAINT evidence_project_fk FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  ADD INDEX evidence_project (project_id);
ALTER TABLE progress_records
  ADD CONSTRAINT progress_records_item_fk FOREIGN KEY (node_id) REFERENCES items(id) ON DELETE CASCADE;
ALTER TABLE item_activity
  ADD CONSTRAINT item_activity_item_fk FOREIGN KEY (node_id) REFERENCES items(id) ON DELETE CASCADE;

SET FOREIGN_KEY_CHECKS = 1;
