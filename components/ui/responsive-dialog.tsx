import * as React from 'react'
import { useIsMobile } from '@/hooks/use-mobile'
import { Dialog, DialogContent, DialogHeader, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Drawer, DrawerContent, DrawerHeader, DrawerFooter, DrawerTitle } from '@/components/ui/drawer'

const ResponsiveContext = React.createContext(false)

function ResponsiveDialog({ children, ...props }: React.ComponentProps<typeof Dialog>) {
  const isMobile = useIsMobile()
  const Root = isMobile ? Drawer : Dialog
  return (
    <ResponsiveContext.Provider value={isMobile}>
      <Root {...props}>{children}</Root>
    </ResponsiveContext.Provider>
  )
}

function ResponsiveDialogContent(props: React.ComponentProps<typeof DialogContent>) {
  const isMobile = React.useContext(ResponsiveContext)
  return isMobile ? <DrawerContent {...props} /> : <DialogContent {...props} />
}

function ResponsiveDialogHeader(props: React.ComponentProps<typeof DialogHeader>) {
  const isMobile = React.useContext(ResponsiveContext)
  return isMobile ? <DrawerHeader {...props} /> : <DialogHeader {...props} />
}

function ResponsiveDialogFooter(props: React.ComponentProps<typeof DialogFooter>) {
  const isMobile = React.useContext(ResponsiveContext)
  return isMobile ? <DrawerFooter {...props} /> : <DialogFooter {...props} />
}

function ResponsiveDialogTitle(props: React.ComponentProps<typeof DialogTitle>) {
  const isMobile = React.useContext(ResponsiveContext)
  return isMobile ? <DrawerTitle {...props} /> : <DialogTitle {...props} />
}

export {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
}
