-- 系统之间的平级关系表：kind 表达业务语义，不参与进度聚合，不带父子含义。
CREATE TABLE IF NOT EXISTS system_relations (
  project_id     VARCHAR(64) NOT NULL,
  from_system_id VARCHAR(64) NOT NULL,
  to_system_id   VARCHAR(64) NOT NULL,
  kind           VARCHAR(40) NOT NULL,
  note           TEXT NOT NULL,
  created_at     VARCHAR(32) NOT NULL,
  PRIMARY KEY (project_id, from_system_id, to_system_id, kind),
  INDEX system_relations_to (project_id, to_system_id),
  CONSTRAINT system_relations_project_fk FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT system_relations_from_fk FOREIGN KEY (from_system_id) REFERENCES systems(id) ON DELETE CASCADE,
  CONSTRAINT system_relations_to_fk FOREIGN KEY (to_system_id) REFERENCES systems(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
