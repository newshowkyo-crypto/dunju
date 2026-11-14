import TablerIcon from './TablerIcon';

// 原版页面标题栏：user-table-top（h5 标题 + 右侧按钮）
export default function PageHeader({ title, action, onAction, t }) {
  return (
    <div className="user-table-top">
      <div style={{ width: '100%' }}>
        <h5 style={{ fontWeight: 500, fontSize: 20, marginTop: 5, marginBottom: 4 }}>{title}</h5>
      </div>
      {action && (
        <div className="col-6 d-flex justify-content-end">
          <div className="ms-auto">
            <div className="new-fake-btn d-flex ">
              <button className="themeBtn text-center  " onClick={onAction}>
                <TablerIcon name="plus" size={20} className="" />
                {action}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
