import { useCallback, useEffect, useState } from 'react';
import { PageHeader } from '../components/PageHeader';
import { Tag } from '../components/Pills';
import {
  api,
  ApiError,
  type DataStructure,
  type DataStructureField,
  type DataStructureInput,
} from '../lib/api';
import { canWrite, matches, type PageProps } from './shared';

const CATEGORIES = [
  { key: 'config', label: '配置表', hint: 'Luban / xlsx / schema.xml' },
  { key: 'save', label: '存档数据', hint: 'SQLite / SaveProfile / 迁移' },
  { key: 'runtime', label: '运行时数据', hint: 'WorldData / 状态字段' },
  { key: 'protocol', label: '传输与导出', hint: 'DTO / JSON / 协议' },
  { key: 'other', label: '其它', hint: '' },
] as const;

type Category = (typeof CATEGORIES)[number]['key'];

function categoryLabel(key: string): string {
  return CATEGORIES.find((item) => item.key === key)?.label ?? key;
}

interface FormState {
  category: Category;
  name: string;
  location: string;
  description: string;
  fields: DataStructureField[];
}

function emptyForm(): FormState {
  return { category: 'config', name: '', location: '', description: '', fields: [] };
}

function toForm(item: DataStructure): FormState {
  return {
    category: item.category as Category,
    name: item.name,
    location: item.location,
    description: item.description,
    fields: item.fields.map((field) => ({ ...field })),
  };
}

export function DataStructurePage({ workspace, me, query, onQuery }: PageProps) {
  const project = workspace.service.state.project;
  const projectId = project.id;
  const writable = canWrite(me.role);
  const [items, setItems] = useState<DataStructure[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<DataStructure | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm());

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setItems(await api.listDataStructures(projectId));
      setError(null);
    } catch (caught) {
      setError(describe(caught));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  const rows = items.filter((item) =>
    matches(
      query,
      item.name,
      item.location,
      item.description,
      categoryLabel(item.category),
      ...item.fields.flatMap((field) => [field.name, field.type, field.note]),
    ),
  );

  const openForm = (item?: DataStructure) => {
    setEditing(item ?? null);
    setForm(item ? toForm(item) : emptyForm());
    setFormOpen(true);
    setError(null);
  };

  const save = () => {
    const input: DataStructureInput = {
      category: form.category,
      name: form.name.trim(),
      location: form.location.trim(),
      description: form.description.trim(),
      fields: form.fields.map((field) => ({
        name: field.name.trim(),
        type: field.type.trim(),
        note: field.note.trim(),
      })),
    };
    if (input.name === '') {
      setError('结构名称不能为空');
      return;
    }
    if (input.fields.some((field) => field.name === '' || field.type === '')) {
      setError('每个字段都要填写名称和类型');
      return;
    }
    setBusy(true);
    setError(null);
    void (async () => {
      try {
        if (editing) await api.updateDataStructure(projectId, editing.id, input);
        else await api.createDataStructure(projectId, input);
        setItems(await api.listDataStructures(projectId));
        setFormOpen(false);
        setEditing(null);
      } catch (caught) {
        setError(describe(caught));
      } finally {
        setBusy(false);
      }
    })();
  };

  const remove = (item: DataStructure) => {
    if (!window.confirm(`删除数据结构「${item.name}」？`)) return;
    setBusy(true);
    void (async () => {
      try {
        await api.deleteDataStructure(projectId, item.id);
        setItems((prev) => prev.filter((row) => row.id !== item.id));
      } catch (caught) {
        setError(describe(caught));
      } finally {
        setBusy(false);
      }
    })();
  };

  return (
    <>
      <PageHeader
        page="datastruct"
        query={query}
        onQuery={onQuery}
        title={`${project.name} · 数据结构`}
        subtitle="配置表、存档与运行时数据：按项目维护的结构定义"
        searchPlaceholder="搜索结构、字段或类型"
        actions={
          writable ? (
            <button type="button" className="primary" onClick={() => openForm()}>
              + 新增结构
            </button>
          ) : (
            <Tag tone="neutral">只读</Tag>
          )
        }
      />
      <div className="page-body">
        {error ? <p className="notice notice-warn">{error}</p> : null}
        {!writable ? <p className="notice notice-warn">viewer 只能查看数据结构，不能新增或修改。</p> : null}
        <p className="muted small">
          这里维护「{project.name}」项目自己的数据结构定义，存于 <code>data_structures</code> 表并按项目隔离。
          字段按「名称 / 类型 / 备注」记录；也可以在项目设置里用 <code>rdhub ds import</code> 批量导入。
        </p>

        {loading ? (
          <p className="muted small">加载中…</p>
        ) : (
          CATEGORIES.map((category) => {
            const group = rows.filter((item) => item.category === category.key);
            if (group.length === 0) return null;
            return (
              <section className="panel ds-struct-panel" key={category.key}>
                <div className="panel-head">
                  <h2>{category.label}</h2>
                  <span className="muted small">{category.hint}</span>
                </div>
                <div className="ds-struct-grid">
                  {group.map((item) => (
                    <article className="ds-struct" key={item.id}>
                      <div className="ds-struct-head">
                        <h3>{item.name}</h3>
                        {writable ? (
                          <span className="row">
                            <button type="button" className="link-button" onClick={() => openForm(item)}>编辑</button>
                            <button type="button" className="link-button text-danger" disabled={busy} onClick={() => remove(item)}>删除</button>
                          </span>
                        ) : null}
                      </div>
                      {item.location ? <p className="ds-struct-location mono">{item.location}</p> : null}
                      {item.description ? <p className="ds-struct-note">{item.description}</p> : null}
                      <div className="ds-struct-fields">
                        {item.fields.map((field, index) => (
                          <div className="ds-struct-field" key={`${field.name}-${index}`}>
                            <span className="ds-struct-field-name mono">{field.name}</span>
                            <span className="ds-struct-field-type">{field.type}</span>
                            <span className="ds-struct-field-note">{field.note}</span>
                          </div>
                        ))}
                        {item.fields.length === 0 ? <p className="muted small">没有登记字段</p> : null}
                      </div>
                    </article>
                  ))}
                </div>
              </section>
            );
          })
        )}

        {!loading && rows.length === 0 ? (
          <section className="panel">
            <p className="muted small ds-struct-empty">
              还没有登记数据结构。{writable ? '点右上角「新增结构」，或用 rdhub ds import 批量导入。' : ''}
            </p>
          </section>
        ) : null}

        {formOpen || editing ? (
          <section className="panel ds-struct-form">
            <div className="panel-head">
              <h2>{editing ? '编辑数据结构' : '新增数据结构'}</h2>
              <button type="button" className="link-button" onClick={() => { setFormOpen(false); setEditing(null); }}>
                取消
              </button>
            </div>
            <div className="ds-form-grid">
              <label className="field">
                <span>分类</span>
                <select value={form.category} onChange={(event) => setForm({ ...form, category: event.target.value as Category })}>
                  {CATEGORIES.map((category) => (
                    <option value={category.key} key={category.key}>{category.label}</option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>结构名称</span>
                <input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="例如：TbItem / SaveProfile" />
              </label>
              <label className="field">
                <span>来源 / 位置</span>
                <input value={form.location} onChange={(event) => setForm({ ...form, location: event.target.value })} placeholder="例如：ConfigTables/Datas/#Item.xlsx" />
              </label>
              <label className="field">
                <span>说明</span>
                <textarea value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} placeholder="这个结构负责什么、有哪些约束" />
              </label>
            </div>
            <div className="ds-form-fields">
              <div className="row">
                <strong className="ds-form-fields-title">字段</strong>
                <button type="button" className="ghost" onClick={() => setForm({ ...form, fields: [...form.fields, { name: '', type: '', note: '' }] })}>
                  + 添加字段
                </button>
              </div>
              {form.fields.map((field, index) => (
                <div className="row ds-form-field" key={index}>
                  <input className="mono" value={field.name} onChange={(event) => setForm({ ...form, fields: form.fields.map((row, i) => i === index ? { ...row, name: event.target.value } : row) })} placeholder="字段名" />
                  <input className="mono" value={field.type} onChange={(event) => setForm({ ...form, fields: form.fields.map((row, i) => i === index ? { ...row, type: event.target.value } : row) })} placeholder="类型" />
                  <input value={field.note} onChange={(event) => setForm({ ...form, fields: form.fields.map((row, i) => i === index ? { ...row, note: event.target.value } : row) })} placeholder="说明（可选）" />
                  <button type="button" className="link-button text-danger" onClick={() => setForm({ ...form, fields: form.fields.filter((_, i) => i !== index) })}>移除</button>
                </div>
              ))}
            </div>
            <div className="row">
              <button type="button" className="primary" disabled={busy || form.name.trim() === ''} onClick={save}>{busy ? '保存中…' : '保存'}</button>
            </div>
          </section>
        ) : null}
      </div>
    </>
  );
}

function describe(caught: unknown): string {
  return caught instanceof ApiError ? `${caught.code}：${caught.message}` : String(caught);
}
