import AccountShell from './AccountShell';

export default function AccountLayout({ title, ...rest }) {
  return <AccountShell mobileTitle={title} {...rest} />;
}
