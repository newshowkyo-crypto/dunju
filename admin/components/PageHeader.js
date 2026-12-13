import TablerIcon from './TablerIcon';

export default function PageHeader({ title, action, onAction, disabled, actionClass = '' }) {
  return (
    <header className="ops-heading">
      <h1>{title}</h1>
      {action && (
        <button type="button" className={`ops-primary ${actionClass}`} disabled={disabled} onClick={onAction}>
          <TablerIcon name="plus" size={18} />{action}
        </button>
      )}
    </header>
  );
}
