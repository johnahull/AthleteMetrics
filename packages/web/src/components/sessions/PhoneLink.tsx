/** A phone number that calls when tapped */
export function PhoneLink({ phone }: { phone: string }) {
  return <a className="text-primary underline underline-offset-2" href={`tel:${phone.replace(/[^\d+]/g, "")}`}>{phone}</a>;
}
