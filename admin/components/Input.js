import { uiText } from '../lib/i18n';
import { useId, useState } from 'react';
import Visibility from '@mui/icons-material/Visibility';
import VisibilityOff from '@mui/icons-material/VisibilityOff';

// 原版表单输入：custom-input > label.m-0 + input.form-input + errorMessage / passHideShow
export default function Input({
  label,
  name,
  id,
  type = 'text',
  onChange,
  newClass,
  value,
  defaultValue,
  errorMessage,
  placeholder,
  disabled,
  onFocus,
  readOnly,
  onKeyPress,
  checked,
  onClick,
  required,
  style,
  accept,
  fieldClass,
  labelShow,
  lang = 'zh',
  autoComplete,
  maxLength,
}) {
  const [visible, setVisible] = useState(false);
  const uid = useId();
  const inputId = id || name || uid;
  const errorId = uid + '-error';

  return (
    <div
      className={`custom-input ${type} ${newClass || ''} ${type === 'gender' ? 'me-2 mb-0' : ''}`}
    >
      {false === labelShow ? (
        ' '
      ) : (
        <label className="m-0" htmlFor={inputId}>
          {label}
        </label>
      )}
      <input
        type={type === 'password' && visible ? 'text' : type}
        id={inputId}
        aria-label={labelShow === false ? label || placeholder : undefined}
        aria-invalid={errorMessage ? true : undefined}
        aria-describedby={errorMessage ? errorId : undefined}
        maxLength={maxLength}
        className={`${type === 'file' ? 'form-control' : 'form-input'}  ${fieldClass || ''}`}
        onChange={onChange}
        value={value}
        defaultValue={defaultValue}
        name={name}
        placeholder={placeholder}
        disabled={disabled}
        readOnly={readOnly}
        onKeyDown={onKeyPress}
        checked={checked}
        onClick={onClick}
        required={required}
        onFocus={onFocus}
        style={style}
        accept={accept}
        autoComplete={autoComplete || 'off'}
      />
      {errorMessage && <p id={errorId} className="errorMessage" role="alert">{errorMessage}</p>}
      {type === 'password' && (
        <button
          type="button"
          aria-label={uiText(lang, '显示密码', 'Show password')}
          aria-pressed={visible}
          disabled={disabled}
          className="passHideShow"
          onClick={() => setVisible(!visible)}
        >
          {visible ? <Visibility /> : <VisibilityOff />}
        </button>
      )}
      {type === 'search' && !value && (
        <div className="searching">
          <i className="fa-solid fa-magnifying-glass"></i>
        </div>
      )}
    </div>
  );
}
