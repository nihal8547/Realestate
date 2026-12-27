import NextLink from 'next/link';
import type { ComponentProps } from 'react';

/** Next.js loads every linked page in advance, about 40 extra requests on a list. Pages here are small, so they load when clicked. */
export default function Link(props: ComponentProps<typeof NextLink>) { return <NextLink prefetch={false} {...props} />; }
