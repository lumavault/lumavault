import { createFormHook } from '@tanstack/react-form'

import { fieldContext, formContext } from './context'
import {
  CheckboxField,
  DateField,
  PasswordField,
  SelectField,
  TextareaField,
  TextField,
} from './fields'
import { SubmitButton } from './submit-button'

export const {
  useAppForm,
  withForm,
  withFieldGroup,
  useTypedAppFormContext,
  extendForm,
} = createFormHook({
  fieldContext,
  formContext,
  fieldComponents: {
    TextField,
    PasswordField,
    TextareaField,
    CheckboxField,
    SelectField,
    DateField,
  },
  formComponents: {
    SubmitButton,
  },
})
